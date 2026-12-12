// Package settings holds the instance-wide settings the instance owner
// controls. There is exactly one row; the migration creates it.
package settings

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/user"
)

// ErrOwnerRequired is returned when anyone but the superadmin writes a setting.
var ErrOwnerRequired = errors.New("only the superadmin can change instance settings")

// ErrUnknownLifetime is returned for a link preview lifetime other than
// PreviewLifetimes.
var ErrUnknownLifetime = errors.New("link preview lifetime must be 15, 60 or 1440 minutes")

// ErrNoLinkPreviewKey is returned when the stored signing key is missing or
// not 32 bytes - a database the link preview migration has not run on.
var ErrNoLinkPreviewKey = errors.New("link preview key missing")

// ErrUnknownShareLifetime is returned for a public share lifetime other than
// ShareLifetimes.
var ErrUnknownShareLifetime = errors.New("public share lifetime must be 1, 7, 30 or 365 days")

// ErrUnknownHour is returned for a digest hour outside 0 to 23.
var ErrUnknownHour = errors.New("hour must be 0 to 23")

// PreviewLifetimes are the minutes a link preview may last, shortest first.
var PreviewLifetimes = []int{15, 60, 1440}

// ShareLifetimes are the days a public share may last, shortest first. Absent
// from a request or nil in Settings means permanent.
var ShareLifetimes = []int{1, 7, 30, 365}

// Settings is the instance-wide configuration.
type Settings struct {
	// RecipesLockedByDefault makes every recipe whose edit policy is
	// "default" editable only by its author and admins.
	RecipesLockedByDefault bool `json:"recipesLockedByDefault"`
	// LinkPreviews lets a recipe link shared from the app show the recipe's
	// title, description and cover to a crawler that is not signed in.
	LinkPreviews bool `json:"linkPreviews"`
	// LinkPreviewMinutes is how long such a link shows the recipe.
	LinkPreviewMinutes int `json:"linkPreviewMinutes" enum:"15,60,1440"`
	// PublicShares lets members turn a recipe into a public, read-only link.
	PublicShares bool `json:"publicShares"`
	// PublicShareDefaultDays is the lifetime preselected when a member
	// creates a public link; nil is permanent.
	PublicShareDefaultDays *int `json:"publicShareDefaultDays" enum:"1,7,30,365"`
	// PublicShareMaxDays is the longest lifetime a public link may have; nil
	// is no maximum (permanent links allowed).
	PublicShareMaxDays *int `json:"publicShareMaxDays" enum:"1,7,30,365"`
	// PublicShareAttribution names Rezepte, with a link to the project, at
	// the foot of a public share page and of a recipe card passed on as a
	// picture.
	PublicShareAttribution bool `json:"publicShareAttribution"`
	// PublicShareSharer names the member who shared a recipe, by display
	// name and an initial on their color, at the foot of its public page.
	PublicShareSharer bool `json:"publicShareSharer"`
	// RecipeDigestHour is the hour, in the server's time zone, the daily
	// new recipes notification goes out by mail and push.
	RecipeDigestHour int `json:"recipeDigestHour" minimum:"0" maximum:"23"`
}

// Service reads and writes the instance settings.
type Service struct {
	conn *sql.DB
	q    *sqlc.Queries
}

// NewService returns a Service backed by conn.
func NewService(conn *sql.DB) *Service {
	return &Service{conn: conn, q: sqlc.New(conn)}
}

// Get returns the current settings.
func (s *Service) Get(ctx context.Context) (Settings, error) {
	return get(ctx, s.q)
}

func get(ctx context.Context, q *sqlc.Queries) (Settings, error) {
	row, err := q.GetInstanceSettings(ctx)
	if err != nil {
		return Settings{}, fmt.Errorf("get instance settings: %w", err)
	}
	return Settings{
		RecipesLockedByDefault: row.RecipesLockedByDefault,
		LinkPreviews:           row.LinkPreviews,
		LinkPreviewMinutes:     int(row.LinkPreviewMinutes),
		PublicShares:           row.PublicShares,
		PublicShareDefaultDays: db.Conv[int](row.PublicShareDefaultDays),
		PublicShareMaxDays:     db.Conv[int](row.PublicShareMaxDays),
		PublicShareAttribution: row.PublicShareAttribution,
		PublicShareSharer:      row.PublicShareSharer,
		RecipeDigestHour:       int(row.RecipeDigestHour),
	}, nil
}

// Patch names the settings an Update changes and is the update-settings
// body; a nil field, or a lifetime that is not Set, keeps the stored value.
// The fields mean what the Settings fields of the same name mean.
type Patch struct {
	RecipesLockedByDefault *bool `json:"recipesLockedByDefault,omitempty" required:"false" doc:"Lock every recipe on the default policy to its author and admins"`
	LinkPreviews           *bool `json:"linkPreviews,omitempty" required:"false" doc:"Let a recipe link shared from the app show the recipe's title, description and cover in link previews"`
	LinkPreviewMinutes     *int  `json:"linkPreviewMinutes,omitempty" required:"false" enum:"15,60,1440" doc:"How many minutes such a link shows the recipe"`
	PublicShares           *bool `json:"publicShares,omitempty" required:"false" doc:"Let members turn a recipe into a public, read-only link"`
	PublicShareDefaultDays Days  `json:"publicShareDefaultDays,omitzero" required:"false" enum:"1,7,30,365" doc:"Lifetime preselected when a member creates a public link; omitted leaves it unchanged, null makes it permanent"`
	PublicShareMaxDays     Days  `json:"publicShareMaxDays,omitzero" required:"false" enum:"1,7,30,365" doc:"Longest lifetime a public link may have; omitted leaves it unchanged, null removes the maximum"`
	PublicShareAttribution *bool `json:"publicShareAttribution,omitempty" required:"false" doc:"Name Rezepte, with a link to the project, at the foot of a public share page and of a recipe card"`
	PublicShareSharer      *bool `json:"publicShareSharer,omitempty" required:"false" doc:"Name the member who shared a recipe, by display name and an initial on their color, at the foot of its public page"`
	RecipeDigestHour       *int  `json:"recipeDigestHour,omitempty" required:"false" minimum:"0" maximum:"23" doc:"Hour, 0 to 23 in the server's time zone, of the daily new-recipes notification, by mail and push"`
}

// Days is a public share lifetime a Patch may set: Set with Value nil makes
// it permanent, Set with a count sets that count. Over the wire it tells
// apart three states a plain *int cannot: the key absent (not Set), the key
// sent as null (permanent) and a day count. The lifetimes are genuinely
// nullable, not merely optional, so "send null to make it permanent again"
// has to be expressible once a maximum has been set.
type Days struct {
	Set   bool
	Value *int
}

// Update writes the settings p names in one transaction and returns them
// all. Only the superadmin may; everybody else gets ErrOwnerRequired. Every
// value is checked before anything is written, so a refused PATCH changes
// nothing: a lifetime other than PreviewLifetimes is ErrUnknownLifetime, an
// hour outside 0 to 23 ErrUnknownHour, a share lifetime other than
// ShareLifetimes ErrUnknownShareLifetime. When the maximum share lifetime is
// set and the default is permanent or longer, the default is lowered to it:
// the default may never promise a lifetime the maximum forbids.
func (s *Service) Update(ctx context.Context, actor user.User, p Patch) (Settings, error) {
	if !actor.Role.IsSuperadmin() {
		return Settings{}, ErrOwnerRequired
	}
	if p.LinkPreviewMinutes != nil && !slices.Contains(PreviewLifetimes, *p.LinkPreviewMinutes) {
		return Settings{}, ErrUnknownLifetime
	}
	if h := p.RecipeDigestHour; h != nil && (*h < 0 || *h > 23) {
		return Settings{}, ErrUnknownHour
	}
	for _, d := range []Days{p.PublicShareDefaultDays, p.PublicShareMaxDays} {
		if d.Value != nil && !slices.Contains(ShareLifetimes, *d.Value) {
			return Settings{}, ErrUnknownShareLifetime
		}
	}
	var out Settings
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		for _, b := range []struct {
			on  *bool
			set func(context.Context, bool) error
		}{
			{p.RecipesLockedByDefault, q.SetRecipesLockedByDefault},
			{p.LinkPreviews, q.SetLinkPreviews},
			{p.PublicShares, q.SetPublicShares},
			{p.PublicShareAttribution, q.SetPublicShareAttribution},
			{p.PublicShareSharer, q.SetPublicShareSharer},
		} {
			if b.on != nil {
				if err := b.set(ctx, *b.on); err != nil {
					return fmt.Errorf("set instance setting: %w", err)
				}
			}
		}
		if p.LinkPreviewMinutes != nil {
			if err := q.SetLinkPreviewMinutes(ctx, int64(*p.LinkPreviewMinutes)); err != nil {
				return fmt.Errorf("set link preview minutes: %w", err)
			}
		}
		if p.RecipeDigestHour != nil {
			if err := q.SetRecipeDigestHour(ctx, int64(*p.RecipeDigestHour)); err != nil {
				return fmt.Errorf("set recipe digest hour: %w", err)
			}
		}
		if p.PublicShareDefaultDays.Set || p.PublicShareMaxDays.Set {
			// Both columns are written in one statement, so the one the
			// patch leaves alone keeps its stored value.
			current, err := get(ctx, q)
			if err != nil {
				return err
			}
			defaultDays, maxDays := current.PublicShareDefaultDays, current.PublicShareMaxDays
			if p.PublicShareDefaultDays.Set {
				defaultDays = p.PublicShareDefaultDays.Value
			}
			if p.PublicShareMaxDays.Set {
				maxDays = p.PublicShareMaxDays.Value
			}
			if maxDays != nil && (defaultDays == nil || *defaultDays > *maxDays) {
				defaultDays = maxDays
			}
			if err := q.SetShareLifetimes(ctx, sqlc.SetShareLifetimesParams{
				PublicShareDefaultDays: db.Conv[int64](defaultDays),
				PublicShareMaxDays:     db.Conv[int64](maxDays),
			}); err != nil {
				return fmt.Errorf("set share lifetimes: %w", err)
			}
		}
		var err error
		out, err = get(ctx, q)
		return err
	})
	return out, err
}

// The setters below change settings through Update for the demo seed.

// SetPublicShares switches whether members may create public recipe links.
func (s *Service) SetPublicShares(ctx context.Context, actor user.User, on bool) error {
	_, err := s.Update(ctx, actor, Patch{PublicShares: &on})
	return err
}

// SetShareLifetimes sets both the default and the maximum lifetime, in
// days, of a new public share; nil is permanent.
func (s *Service) SetShareLifetimes(ctx context.Context, actor user.User, defaultDays, maxDays *int) error {
	_, err := s.Update(ctx, actor, Patch{PublicShareDefaultDays: Days{true, defaultDays}, PublicShareMaxDays: Days{true, maxDays}})
	return err
}

// LinkPreviewKey returns the 32-byte instance key link preview tokens and
// the unsubscribe links in mails are signed with, each under its own
// sign label. It never leaves the service: Settings does not carry it.
func (s *Service) LinkPreviewKey(ctx context.Context) ([]byte, error) {
	key, err := s.q.GetLinkPreviewKey(ctx)
	if err != nil {
		return nil, fmt.Errorf("get link preview key: %w", err)
	}
	if len(key) != 32 {
		return nil, ErrNoLinkPreviewKey
	}
	return key, nil
}
