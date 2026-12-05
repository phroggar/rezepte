package user

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
)

// ErrIdentityTaken means the provider identity already belongs to another
// account, or this account already has an identity at that provider.
var ErrIdentityTaken = errors.New("identity already linked")

// ErrLastCredential means removing the identity would leave the account with
// no way to sign in.
var ErrLastCredential = errors.New("account has no password; set one before disconnecting")

// ByIdentity returns the account linked to (issuer, subject).
func (s *Service) ByIdentity(ctx context.Context, issuer, subject string) (User, error) {
	row, err := s.q.GetUserByIdentity(ctx, sqlc.GetUserByIdentityParams{Issuer: issuer, Subject: subject})
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("get user by identity: %w", err)
	}
	return fromRow(row)
}

// LinkIdentity links (issuer, subject) to userID and reports whether it
// added a row. Linking the identity the account already has is a no-op
// (false), so a caller tells the holder only of a link that is new.
func (s *Service) LinkIdentity(ctx context.Context, userID, issuer, subject string) (bool, error) {
	u, err := s.ByIdentity(ctx, issuer, subject)
	switch {
	case err == nil && u.ID == userID:
		return false, nil
	case err == nil:
		return false, ErrIdentityTaken
	case !errors.Is(err, ErrNotFound):
		return false, err
	}
	err = s.q.InsertIdentity(ctx, sqlc.InsertIdentityParams{
		UserID: userID, Issuer: issuer, Subject: subject, CreatedAt: db.FormatTime(s.now()),
	})
	if db.IsUniqueViolation(err) || isPrimaryKeyViolation(err) {
		return false, ErrIdentityTaken
	}
	if err != nil {
		return false, fmt.Errorf("link identity to %s: %w", userID, err)
	}
	return true, nil
}

// IdentityLinkedAt reports when userID linked its identity at issuer.
func (s *Service) IdentityLinkedAt(ctx context.Context, userID, issuer string) (time.Time, error) {
	row, err := s.q.GetIdentityOfUser(ctx, sqlc.GetIdentityOfUserParams{UserID: userID, Issuer: issuer})
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, ErrNotFound
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("get identity of %s: %w", userID, err)
	}
	return db.ParseTime(row.CreatedAt)
}

// UnlinkIdentity removes userID's identity at issuer, unless it is the
// account's only way in.
func (s *Service) UnlinkIdentity(ctx context.Context, userID, issuer string) error {
	u, err := s.ByID(ctx, userID)
	if err != nil {
		return err
	}
	if !u.HasPassword {
		return ErrLastCredential
	}
	return s.deleteIdentity(ctx, userID, issuer)
}

// RemoveIdentity is an admin disconnecting userID's identity at issuer, under
// the rank rule of a password reset (GuardTarget). Unlike UnlinkIdentity it
// does not need a password to remain: the admin follows up with a setup link.
func (s *Service) RemoveIdentity(ctx context.Context, actor User, userID, issuer string) error {
	target, err := s.ByID(ctx, userID)
	if err != nil {
		return err
	}
	if err := GuardTarget(actor.Role, target.Role); err != nil {
		return err
	}
	return s.deleteIdentity(ctx, userID, issuer)
}

func (s *Service) deleteIdentity(ctx context.Context, userID, issuer string) error {
	n, err := s.q.DeleteIdentityOfUser(ctx, sqlc.DeleteIdentityOfUserParams{UserID: userID, Issuer: issuer})
	if err != nil {
		return fmt.Errorf("unlink identity of %s: %w", userID, err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// LinkedUserIDs is the set of accounts with an identity at issuer, for the
// admin's people list.
func (s *Service) LinkedUserIDs(ctx context.Context, issuer string) (map[string]bool, error) {
	ids, err := s.q.ListLinkedUserIDs(ctx, issuer)
	if err != nil {
		return nil, fmt.Errorf("list linked users: %w", err)
	}
	linked := make(map[string]bool, len(ids))
	for _, id := range ids {
		linked[id] = true
	}
	return linked, nil
}

// IdentityAccount is what a provider tells us about a first-time sign-in.
type IdentityAccount struct{ Issuer, Subject, Username, DisplayName string }

// CreateFromIdentity returns the account linked to (Issuer, Subject),
// creating a passwordless RoleUser account linked to it when there is none.
// created is false when the identity was already linked (a concurrent first
// sign-in). Username is tried as is, then "-2".."-9", then "-" plus six random
// lower-case characters; an invalid DisplayName is replaced by "" (falls back
// to the username) before the first attempt.
func (s *Service) CreateFromIdentity(ctx context.Context, a IdentityAccount) (u User, created bool, err error) {
	dn := a.DisplayName
	if _, err := normalizeDisplayName(dn, a.Username); err != nil {
		dn = ""
	}
	name := strings.TrimSpace(a.Username)
	cands := []string{name}
	for i := 2; i <= 9; i++ {
		cands = append(cands, name+"-"+strconv.Itoa(i))
	}
	cands = append(cands, name+"-"+strings.ToLower(rand.Text()[:6]))
	err = db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := q.GetUserByIdentity(ctx, sqlc.GetUserByIdentityParams{Issuer: a.Issuer, Subject: a.Subject})
		if err == nil {
			u, err = fromRow(row)
			return err
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("get user by identity: %w", err)
		}
		for _, cand := range cands {
			u, err = s.create(ctx, q, CreateParams{Username: cand, DisplayName: dn, Role: RoleUser})
			if !errors.Is(err, ErrUsernameTaken) {
				break
			}
		}
		if err != nil {
			return err
		}
		if err := q.InsertIdentity(ctx, sqlc.InsertIdentityParams{
			UserID: u.ID, Issuer: a.Issuer, Subject: a.Subject, CreatedAt: db.FormatTime(s.now()),
		}); err != nil {
			return fmt.Errorf("link identity to %s: %w", u.ID, err)
		}
		created = true
		return nil
	})
	if err != nil {
		return User{}, false, err
	}
	return u, created, nil
}
