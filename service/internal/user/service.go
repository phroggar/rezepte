// Package user manages accounts and password verification.
package user

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"
	"uuid"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
)

// Role is the authorization level of a user.
type Role string

// Roles known to the service, in ascending rank: a superadmin is an admin,
// an admin is not a superadmin.
const (
	RoleSuperadmin Role = "superadmin"
	RoleAdmin      Role = "admin"
	RoleUser       Role = "user"
)

// IsAdmin reports whether r carries admin rights. The superadmin does, so
// this is the only way to ask the question - a bare comparison against
// RoleAdmin silently excludes the instance owner and is always a bug.
func (r Role) IsAdmin() bool { return r == RoleAdmin || r == RoleSuperadmin }

// IsSuperadmin reports whether r is the instance owner.
func (r Role) IsSuperadmin() bool { return r == RoleSuperadmin }

// User is an account without secrets.
type User struct {
	ID          string
	Username    string
	DisplayName string
	Role        Role
	Color       Color
	Locale      Locale
	CreatedAt   time.Time
	UpdatedAt   time.Time
	// CanSharePublicly is whether this person may create or keep a public
	// recipe link. An admin withdraws it per person; it is separate from the
	// instance-wide public sharing switch in package settings.
	CanSharePublicly bool
	// AvatarID names the current picture under <data>/avatars/<ID>/; nil when there is none.
	AvatarID *string
	// Email is profile data, never an identity. EmailVerified is true once an
	// identity provider vouched for it or the person proved they read it (a
	// confirmation link, or a setup link mailed there).
	Email         string
	EmailVerified bool
	// HasPassword is false for an account set up through a setup link or an
	// identity provider only; such an account cannot sign in with a password.
	HasPassword bool
	// LastActiveAt is when the account was last active (see auth.touchActive);
	// nil when never recorded.
	LastActiveAt *time.Time
	// ShowPlanDates is whether recipe pages show this person's plan dates.
	ShowPlanDates bool
}

// Errors returned by the service.
var (
	ErrNotFound              = errors.New("user not found")
	ErrUsernameTaken         = errors.New("username already taken")
	ErrInvalidUsername       = errors.New("username must not be empty")
	ErrInvalidCredentials    = errors.New("invalid username or password")
	ErrAdminPasswordRequired = errors.New("REZEPTE_ADMIN_PASSWORD is required on first start")
	ErrSelfDelete            = errors.New("cannot delete your own account")
	ErrWrongPassword         = errors.New("current password is wrong")
	ErrSuperadminProtected   = errors.New("the superadmin cannot be deleted, demoted or reset, and the role cannot be handed out")
	ErrSuperadminRequired    = errors.New("only the superadmin can manage admins")
	ErrNoSuperadmin          = errors.New("no superadmin in a non-empty users table; recreate the database")
	ErrInvalidColor          = errors.New("unknown color")
	ErrDisplayNameTooLong    = errors.New("display name is too long")
	ErrInvalidDisplayName    = errors.New("display name must not contain control characters")
	ErrInvalidLocale         = errors.New("unknown interface language")
)

// Service reads and writes users.
type Service struct {
	conn          *sql.DB
	q             *sqlc.Queries
	now           func() time.Time
	defaultLocale Locale
	onDeleted     func(id string)
}

// NewService returns a Service backed by conn. defaultLocale is the interface
// language new accounts get when the caller names none; it comes from
// REZEPTE_LOCALE, and "" means BaseLocale, so a test or a tool needs no
// configuration.
func NewService(conn *sql.DB, defaultLocale Locale) *Service {
	return &Service{conn: conn, q: sqlc.New(conn), now: time.Now, defaultLocale: cmp.Or(defaultLocale, BaseLocale)}
}

// CreateParams is what it takes to open an account. DisplayName, Color and
// Locale are optional: an empty DisplayName becomes the trimmed username, an
// empty Color becomes the least-used color of the palette, and an empty
// Locale becomes the service's default locale, set from REZEPTE_LOCALE.
// create is the single writer of a user row - Create, the bootstrap, the demo
// seed and CreateFromIdentity all reach the table through it - so those
// defaults belong here and nowhere else.
type CreateParams struct {
	Username    string
	Password    string
	Role        Role
	DisplayName string
	Color       Color
	Locale      Locale
	// Email is the profile address, stored unverified. Empty means none.
	Email string
}

// Create stores a new user with a hashed password. username is trimmed of
// surrounding whitespace first; a username that is empty after trimming is
// rejected with ErrInvalidUsername.
func (s *Service) Create(ctx context.Context, p CreateParams) (User, error) {
	return s.create(ctx, s.q, p)
}

// create is Create on q, so a caller can run it inside its own transaction.
func (s *Service) create(ctx context.Context, q *sqlc.Queries, p CreateParams) (User, error) {
	username := strings.TrimSpace(p.Username)
	if username == "" {
		return User{}, ErrInvalidUsername
	}
	displayName, err := normalizeDisplayName(p.DisplayName, username)
	if err != nil {
		return User{}, err
	}
	color := p.Color
	if color == "" {
		color, err = s.defaultColor(ctx, q)
		if err != nil {
			return User{}, err
		}
	} else if _, err := ParseColor(string(color)); err != nil {
		return User{}, err
	}
	locale := p.Locale
	if locale == "" {
		locale = s.defaultLocale
	} else if _, err := ParseLocale(string(locale)); err != nil {
		return User{}, err
	}
	email, err := ParseEmail(p.Email)
	if err != nil {
		return User{}, err
	}
	// An empty password is an account without one: it signs in through a
	// setup link or an identity provider. The owner is the instance's way
	// back in and always has one.
	hash := ""
	if p.Password != "" {
		hash, err = HashPassword(ctx, p.Password)
		if err != nil {
			return User{}, err
		}
	} else if p.Role == RoleSuperadmin {
		return User{}, ErrAdminPasswordRequired
	}
	now := db.FormatTime(s.now())
	row, err := q.CreateUser(ctx, sqlc.CreateUserParams{
		ID:           uuid.NewV7().String(),
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: hash,
		Role:         string(p.Role),
		Color:        string(color),
		Locale:       string(locale),
		Email:        email,
		CreatedAt:    now,
		UpdatedAt:    now,
	})
	if err != nil {
		if db.IsUniqueViolation(err) {
			return User{}, ErrUsernameTaken
		}
		return User{}, fmt.Errorf("insert user: %w", err)
	}
	return fromRow(row)
}

// defaultColor picks the color for an account that did not ask for one. Create
// counts and inserts as two separate statements, so two accounts created in
// the same instant can land on the same color; CreateFromIdentity counts
// inside its transaction. A duplicate is allowed by design, so nothing locks
// against it.
func (s *Service) defaultColor(ctx context.Context, q *sqlc.Queries) (Color, error) {
	usage, err := colorUsage(ctx, q)
	if err != nil {
		return "", err
	}
	return leastUsed(usage), nil
}

// ColorUsage counts how many accounts hold each color, in palette order,
// including the colors nobody holds.
func (s *Service) ColorUsage(ctx context.Context) ([]ColorCount, error) {
	return colorUsage(ctx, s.q)
}

func colorUsage(ctx context.Context, q *sqlc.Queries) ([]ColorCount, error) {
	rows, err := q.CountUsersByColor(ctx)
	if err != nil {
		return nil, fmt.Errorf("count users by color: %w", err)
	}
	counts := make(map[Color]int, len(rows))
	for _, r := range rows {
		counts[Color(r.Color)] = int(r.UserCount)
	}
	return fillPalette(counts), nil
}

// ByID loads a user by id.
func (s *Service) ByID(ctx context.Context, id string) (User, error) {
	row, err := s.q.GetUserByID(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("get user %s: %w", id, err)
	}
	return fromRow(row)
}

// ByUsername loads a user by login name, trimmed like Authenticate trims it
// and matched without regard to ASCII case like the username column.
func (s *Service) ByUsername(ctx context.Context, username string) (User, error) {
	row, err := s.q.GetUserByUsername(ctx, strings.TrimSpace(username))
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("get user by username: %w", err)
	}
	return fromRow(row)
}

// ListByVerifiedEmail returns every account whose confirmed address is
// address, ignoring ASCII case, ordered by username.
func (s *Service) ListByVerifiedEmail(ctx context.Context, address string) ([]User, error) {
	rows, err := s.q.ListUsersByVerifiedEmail(ctx, strings.TrimSpace(address))
	if err != nil {
		return nil, fmt.Errorf("list users by email: %w", err)
	}
	users := make([]User, 0, len(rows))
	for _, row := range rows {
		u, err := fromRow(row)
		if err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, nil
}

// MarkEmailVerified confirms id's address, but only while it is still
// address, and reports whether it was. The demo seed uses it; a confirmation
// link runs the same query inside its own transaction (auth.Service.Confirm).
func (s *Service) MarkEmailVerified(ctx context.Context, id, address string) (bool, error) {
	n, err := s.q.VerifyEmailIfMatches(ctx, sqlc.VerifyEmailIfMatchesParams{
		UpdatedAt: db.FormatTime(s.now()), ID: id, Email: address,
	})
	if err != nil {
		return false, fmt.Errorf("verify email of %s: %w", id, err)
	}
	return n > 0, nil
}

// List returns every user ordered by username.
func (s *Service) List(ctx context.Context) ([]User, error) {
	rows, err := s.q.ListUsers(ctx)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	users := make([]User, 0, len(rows))
	for _, row := range rows {
		u, err := fromRow(row)
		if err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, nil
}

// SetRole changes a user's role. Both rank rules apply: who the target is,
// and which role is being handed out.
func (s *Service) SetRole(ctx context.Context, actor User, id string, role Role) (User, error) {
	var out User
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := getForUpdate(ctx, q, id)
		if err != nil {
			return err
		}
		if err := GuardTarget(actor.Role, Role(row.Role)); err != nil {
			return err
		}
		if err := GuardTarget(actor.Role, role); err != nil {
			return err
		}
		updated, err := q.UpdateUserRole(ctx, sqlc.UpdateUserRoleParams{
			Role:      string(role),
			UpdatedAt: db.FormatTime(s.now()),
			ID:        id,
		})
		if err != nil {
			return fmt.Errorf("update role of %s: %w", id, err)
		}
		out, err = fromRow(updated)
		return err
	})
	return out, err
}

// ProfileUpdate carries the fields a profile write may change. A nil field is
// left as it stands, which is what lets one request set the color alone.
type ProfileUpdate struct {
	DisplayName *string
	Color       *Color
	Locale      *Locale
	Email       *string
	// ShowPlanDates nil keeps the stored value.
	ShowPlanDates *bool
}

// Validate checks every given field the way SetProfile and SetEmail would,
// without writing, so a caller combining several writes can refuse a bad
// value before the first one lands.
func (p ProfileUpdate) Validate() error {
	if p.DisplayName != nil {
		// A name that trims to nothing falls back to the username, which is valid.
		if _, err := normalizeDisplayName(*p.DisplayName, ""); err != nil {
			return err
		}
	}
	if p.Color != nil {
		if _, err := ParseColor(string(*p.Color)); err != nil {
			return err
		}
	}
	if p.Locale != nil {
		if _, err := ParseLocale(string(*p.Locale)); err != nil {
			return err
		}
	}
	if p.Email != nil {
		if _, err := ParseEmail(*p.Email); err != nil {
			return err
		}
	}
	return nil
}

// SetProfile writes a user's display name, color and locale. It takes no actor and
// performs no rank check: its two callers differ in who they may aim at - one
// writes the caller's own row, the other only the owner's doing - and the
// service cannot tell them apart. Authorization is decided at the API
// boundary, by user.GuardProfileEdit.
//
// The read and the write share one transaction so a concurrent write cannot
// land between them and lose the field this call left alone.
func (s *Service) SetProfile(ctx context.Context, id string, p ProfileUpdate) (User, error) {
	var out User
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := getForUpdate(ctx, q, id)
		if err != nil {
			return err
		}
		displayName := row.DisplayName
		if p.DisplayName != nil {
			displayName, err = normalizeDisplayName(*p.DisplayName, row.Username)
			if err != nil {
				return err
			}
		}
		color := Color(row.Color)
		if p.Color != nil {
			color, err = ParseColor(string(*p.Color))
			if err != nil {
				return err
			}
		}
		locale := Locale(row.Locale)
		if p.Locale != nil {
			locale, err = ParseLocale(string(*p.Locale))
			if err != nil {
				return err
			}
		}
		email, verified, err := nextEmail(row, p.Email)
		if err != nil {
			return err
		}
		showPlanDates := row.ShowPlanDates
		if p.ShowPlanDates != nil {
			showPlanDates = *p.ShowPlanDates
		}
		updated, err := q.UpdateUserProfile(ctx, sqlc.UpdateUserProfileParams{
			DisplayName:   displayName,
			Color:         string(color),
			Locale:        string(locale),
			Email:         email,
			EmailVerified: verified,
			ShowPlanDates: showPlanDates,
			UpdatedAt:     db.FormatTime(s.now()),
			ID:            id,
		})
		if err != nil {
			return fmt.Errorf("update profile of %s: %w", id, err)
		}
		out, err = fromRow(updated)
		return err
	})
	return out, err
}

// nextEmail is the address and verified mark a row ends up with when typed is
// written to it. A new address is unverified; the same one in other letters
// is the same mailbox and keeps both the stored spelling and the mark, so it
// changes nothing and mails nothing.
func nextEmail(row sqlc.User, typed *string) (string, bool, error) {
	if typed == nil {
		return row.Email, row.EmailVerified, nil
	}
	parsed, err := ParseEmail(*typed)
	if err != nil {
		return "", false, err
	}
	if !strings.EqualFold(parsed, row.Email) {
		return parsed, false, nil
	}
	return row.Email, row.EmailVerified, nil
}

// SetEmail writes another account's address, clearing the verified mark when
// it changes. It follows GuardTarget like a password reset, checked inside
// the transaction that writes, so the rank read and the write cannot be
// separated by a role change.
func (s *Service) SetEmail(ctx context.Context, actor User, id, email string) (User, error) {
	var out User
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := getForUpdate(ctx, q, id)
		if err != nil {
			return err
		}
		if err := GuardTarget(actor.Role, Role(row.Role)); err != nil {
			return err
		}
		addr, verified, err := nextEmail(row, &email)
		if err != nil {
			return err
		}
		updated, err := q.UpdateUserProfile(ctx, sqlc.UpdateUserProfileParams{
			DisplayName: row.DisplayName, Color: row.Color, Locale: row.Locale,
			Email: addr, EmailVerified: verified, UpdatedAt: db.FormatTime(s.now()), ID: id,
		})
		if err != nil {
			return fmt.Errorf("set email of %s: %w", id, err)
		}
		out, err = fromRow(updated)
		return err
	})
	return out, err
}

// SetEmailIfEmpty stores an address an identity provider supplied, but only
// while the account has none: after that the field is the person's.
func (s *Service) SetEmailIfEmpty(ctx context.Context, id, email string, verified bool) error {
	parsed, err := ParseEmail(email)
	if err != nil || parsed == "" {
		return nil // a provider's unusable address is simply not taken
	}
	if err := s.q.SetEmailIfEmpty(ctx, sqlc.SetEmailIfEmptyParams{
		Email: parsed, EmailVerified: verified, UpdatedAt: db.FormatTime(s.now()), ID: id,
	}); err != nil {
		return fmt.Errorf("set email of %s: %w", id, err)
	}
	return nil
}

// SetCanSharePublicly switches whether id may create or keep a public recipe
// link. It follows GuardTarget like the role change and the password reset:
// an admin switches it for plain users, only the superadmin for admins, and
// the superadmin's own row is refused - public sharing for the whole instance
// is the owner's call, made through package settings, not a per-person switch
// on their own row. The same rule for all three is what lets update-user
// combine them without one landing while another is refused.
func (s *Service) SetCanSharePublicly(ctx context.Context, actor User, id string, on bool) (User, error) {
	var out User
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := getForUpdate(ctx, q, id)
		if err != nil {
			return err
		}
		if err := GuardTarget(actor.Role, Role(row.Role)); err != nil {
			return err
		}
		updated, err := q.SetCanSharePublicly(ctx, sqlc.SetCanSharePubliclyParams{
			CanSharePublicly: on,
			ID:               id,
		})
		if err != nil {
			return fmt.Errorf("set can share publicly of %s: %w", id, err)
		}
		out, err = fromRow(updated)
		return err
	})
	return out, err
}

// OnDeleted sets fn to be called with a user's id once Delete removed
// them, for what is kept outside the database (running and finished photo
// scans). Set it before the first Delete.
func (s *Service) OnDeleted(fn func(id string)) { s.onDeleted = fn }

// Delete removes a user. Deleting yourself is refused, and so is any target
// the actor outranks too little to touch. Recipes the user created or last
// edited move to actor.ID (created_by and updated_by are both NOT NULL and
// have no ON DELETE clause), after actor's own tasty marks on the recipes
// they are about to author are dropped and every entry already on them is
// marked seen for actor. Shopping lists and meal plans they created that have
// an accepted member pass to the member who joined first (handOver); the rest,
// and sessions, go with the row through ON DELETE CASCADE. Once that
// committed, the OnDeleted hook runs.
func (s *Service) Delete(ctx context.Context, actor User, id string) error {
	if actor.ID == id {
		return ErrSelfDelete
	}
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := getForUpdate(ctx, q, id)
		if err != nil {
			return err
		}
		if err := GuardTarget(actor.Role, Role(row.Role)); err != nil {
			return err
		}
		if err := q.DeleteTastyOfNewOwner(ctx, sqlc.DeleteTastyOfNewOwnerParams{NewOwner: actor.ID, OldOwner: id}); err != nil {
			return fmt.Errorf("drop tasty marks on recipes of %s: %w", id, err)
		}
		if err := q.SeeCommentsOfNewOwner(ctx, sqlc.SeeCommentsOfNewOwnerParams{NewOwner: actor.ID, OldOwner: id}); err != nil {
			return fmt.Errorf("mark comments seen on recipes of %s: %w", id, err)
		}
		if err := q.ReassignRecipes(ctx, sqlc.ReassignRecipesParams{NewOwner: actor.ID, OldOwner: id}); err != nil {
			return fmt.Errorf("reassign recipes of %s: %w", id, err)
		}
		if err := handOver(ctx, q, id); err != nil {
			return err
		}
		if _, err := q.DeleteUser(ctx, id); err != nil {
			return fmt.Errorf("delete user %s: %w", id, err)
		}
		return nil
	})
	if err == nil && s.onDeleted != nil {
		s.onDeleted(id)
	}
	return err
}

// handOver gives every shared list and plan of id to its longest member and
// drops that member's own membership row, since a creator is not a member.
func handOver(ctx context.Context, q *sqlc.Queries, id string) error {
	lists, err := q.HandOverShoppingLists(ctx, id)
	if err != nil {
		return fmt.Errorf("hand over shopping lists of %s: %w", id, err)
	}
	for _, l := range lists {
		if _, err := q.DeleteShoppingMembership(ctx, sqlc.DeleteShoppingMembershipParams{ListID: l.ID, UserID: l.CreatedBy}); err != nil {
			return fmt.Errorf("drop membership of new owner of list %s: %w", l.ID, err)
		}
	}
	plans, err := q.HandOverMealPlans(ctx, id)
	if err != nil {
		return fmt.Errorf("hand over meal plans of %s: %w", id, err)
	}
	for _, p := range plans {
		if _, err := q.DeleteMealPlanMembership(ctx, sqlc.DeleteMealPlanMembershipParams{PlanID: p.ID, UserID: p.CreatedBy}); err != nil {
			return fmt.Errorf("drop membership of new owner of plan %s: %w", p.ID, err)
		}
	}
	return nil
}

// SetPassword replaces a password without checking the old one (admin reset).
// It reads the target first because the rank rules apply to it: the superadmin
// is never a valid target, not even for themselves - their password is theirs
// alone, and self-service goes through ChangePassword. The read, the guard and
// the write share one transaction, so a concurrent promotion cannot slip the
// target out from under a check that already passed. It closes any open
// setup link in the same transaction.
func (s *Service) SetPassword(ctx context.Context, actor User, id, password string) error {
	// Hashing is the expensive half and needs no row, so it happens before
	// the transaction: db.Tx takes a write lock at BEGIN, and holding that
	// for an argon2id run would block every other writer for ~100ms.
	hash, err := HashPassword(ctx, password)
	if err != nil {
		return err
	}
	return db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := getForUpdate(ctx, q, id)
		if err != nil {
			return err
		}
		if err := GuardTarget(actor.Role, Role(row.Role)); err != nil {
			return err
		}
		n, err := q.UpdateUserPasswordHash(ctx, sqlc.UpdateUserPasswordHashParams{
			PasswordHash: hash,
			UpdatedAt:    db.FormatTime(s.now()),
			ID:           id,
		})
		if err != nil {
			return fmt.Errorf("update password of %s: %w", id, err)
		}
		if n == 0 {
			return ErrNotFound
		}
		// An open setup link would let whoever holds it overwrite the
		// password just set, and a reset is meant to shut the old ways in.
		if err := q.DeleteSetupLinkOfUser(ctx, id); err != nil {
			return fmt.Errorf("close setup link of %s: %w", id, err)
		}
		return nil
	})
}

// setPassword writes a new hash with no authorization check. ChangePassword
// and the operator reset are its other callers; both have already established
// that the write is allowed.
func (s *Service) setPassword(ctx context.Context, id, password string) error {
	hash, err := HashPassword(ctx, password)
	if err != nil {
		return err
	}
	n, err := s.q.UpdateUserPasswordHash(ctx, sqlc.UpdateUserPasswordHashParams{
		PasswordHash: hash,
		UpdatedAt:    db.FormatTime(s.now()),
		ID:           id,
	})
	if err != nil {
		return fmt.Errorf("update password of %s: %w", id, err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ChangePassword verifies current before storing next. A wrong current
// password yields ErrWrongPassword.
func (s *Service) ChangePassword(ctx context.Context, id, current, next string) error {
	row, err := s.q.GetUserByID(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("get user %s: %w", id, err)
	}
	// Without a password there is nothing to confirm; the caller's session
	// is the proof, as it is for the profile.
	if row.PasswordHash == "" {
		return s.setPassword(ctx, id, next)
	}
	ok, err := VerifyPassword(ctx, row.PasswordHash, current)
	if err != nil {
		return fmt.Errorf("verify password of %s: %w", id, err)
	}
	if !ok {
		return ErrWrongPassword
	}
	return s.setPassword(ctx, id, next)
}

// getForUpdate loads a user, mapping a missing row to ErrNotFound. It must
// run inside the transaction that updates or removes the row: db.Tx opens
// transactions with _txlock=immediate (BEGIN IMMEDIATE), so the isolation
// that keeps the row from changing before the caller writes it back comes
// from that lock, not from this read itself.
func getForUpdate(ctx context.Context, q *sqlc.Queries, id string) (sqlc.User, error) {
	row, err := q.GetUserByID(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return sqlc.User{}, ErrNotFound
	}
	if err != nil {
		return sqlc.User{}, fmt.Errorf("get user %s: %w", id, err)
	}
	return row, nil
}

// dummyHash is a valid argon2id hash with no corresponding password, computed
// once on first use. Authenticate runs VerifyPassword against it for unknown
// usernames so that path costs the same one argon2 evaluation as a real user,
// which keeps an unknown-username response indistinguishable from a
// wrong-password response by timing. It derives its key outside the argon2
// queue: it runs once per process, and a full queue must not make it fail.
var dummyHash = sync.OnceValue(func() string {
	salt := newSalt()
	return encodeHash(salt, idKey([]byte("dummy"), salt, argonTime, argonMemory, argonThreads, argonKeyLen))
})

// Authenticate verifies the password and returns the user. username is
// trimmed the same way Create trims it, so a user created via the UI can
// log in with surrounding spaces typed by mistake. Unknown users and wrong
// passwords both yield ErrInvalidCredentials.
func (s *Service) Authenticate(ctx context.Context, username, password string) (User, error) {
	row, err := s.q.GetUserByUsername(ctx, strings.TrimSpace(username))
	if errors.Is(err, sql.ErrNoRows) {
		// A full queue is reported like it is for a real user, or it
		// would tell which names exist.
		if _, err := VerifyPassword(ctx, dummyHash(), password); err != nil {
			return User{}, fmt.Errorf("verify password: %w", err)
		}
		return User{}, ErrInvalidCredentials
	}
	if err != nil {
		return User{}, fmt.Errorf("get user by username: %w", err)
	}
	if row.PasswordHash == "" {
		// Charged like a wrong password, so timing does not tell which
		// accounts have none.
		if _, err := VerifyPassword(ctx, dummyHash(), password); err != nil {
			return User{}, fmt.Errorf("verify password: %w", err)
		}
		return User{}, ErrInvalidCredentials
	}
	ok, err := VerifyPassword(ctx, row.PasswordHash, password)
	if err != nil {
		return User{}, fmt.Errorf("verify password: %w", err)
	}
	if !ok {
		return User{}, ErrInvalidCredentials
	}
	return fromRow(row)
}

// EnsureSuperadmin creates the instance owner when there is none and the table
// is empty. It asks about the owner rather than about users in general,
// which splits the start into three honest cases: a fresh instance gets the
// bootstrap account, an instance that already has an owner is left alone, and
// a populated instance with no owner refuses to come up rather than run
// without one.
func (s *Service) EnsureSuperadmin(ctx context.Context, username, password string) error {
	_, err := s.q.GetSuperadmin(ctx)
	if err == nil {
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("get superadmin: %w", err)
	}
	n, err := s.q.CountUsers(ctx)
	if err != nil {
		return fmt.Errorf("count users: %w", err)
	}
	if n > 0 {
		return ErrNoSuperadmin
	}
	if password == "" {
		return ErrAdminPasswordRequired
	}
	// Create carries no authorization check - the rank rule for creation
	// lives at the API boundary - which is what lets this write the one
	// superadmin row.
	if _, err := s.Create(ctx, CreateParams{Username: username, Password: password, Role: RoleSuperadmin}); err != nil {
		return fmt.Errorf("create superadmin: %w", err)
	}
	slog.InfoContext(ctx, "auth: owner account created", "username", username)
	return nil
}

// ResetSuperadminPassword sets the owner's password with no acting user. It is
// the operator's way back in after a forgotten password: nobody inside the
// application can reset that account, and the hash is argon2id, so no amount
// of sqlite3 produces a replacement by hand. Reaching this requires shell
// access to the host, which is the operator by definition.
func (s *Service) ResetSuperadminPassword(ctx context.Context, password string) (User, error) {
	row, err := s.q.GetSuperadmin(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNoSuperadmin
	}
	if err != nil {
		return User{}, fmt.Errorf("get superadmin: %w", err)
	}
	if password == "" {
		return User{}, ErrAdminPasswordRequired
	}
	if err := s.setPassword(ctx, row.ID, password); err != nil {
		return User{}, err
	}
	return fromRow(row)
}

func fromRow(row sqlc.User) (User, error) {
	created, err := db.ParseTime(row.CreatedAt)
	if err != nil {
		return User{}, err
	}
	updated, err := db.ParseTime(row.UpdatedAt)
	if err != nil {
		return User{}, err
	}
	var active *time.Time
	if row.LastActiveAt != nil {
		t, err := db.ParseTime(*row.LastActiveAt)
		if err != nil {
			return User{}, err
		}
		active = &t
	}
	return User{
		ID:               row.ID,
		Username:         row.Username,
		DisplayName:      row.DisplayName,
		Role:             Role(row.Role),
		Color:            Color(row.Color),
		Locale:           Locale(row.Locale),
		CreatedAt:        created,
		UpdatedAt:        updated,
		CanSharePublicly: row.CanSharePublicly,
		AvatarID:         row.AvatarID,
		Email:            row.Email,
		EmailVerified:    row.EmailVerified,
		HasPassword:      row.PasswordHash != "",
		LastActiveAt:     active,
		ShowPlanDates:    row.ShowPlanDates,
	}, nil
}

func isPrimaryKeyViolation(err error) bool {
	var serr *sqlite.Error
	return errors.As(err, &serr) && serr.Code() == sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY
}
