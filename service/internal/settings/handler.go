package settings

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
)

// settings is Settings plus what the settings service does not own: whether
// mail is on (package mail), what PDF rendering can do (package pdf) and which AI
// models are set up (package ai).
// huma names a schema after its Go type
// with the first letter raised, so this lowercase name keeps the API
// schema called Settings.
type settings struct {
	Settings
	MailEnabled bool              `json:"mailEnabled" doc:"Whether Rezepte can send mail, which switches the Add account dialog"`
	PDF         PDFInfo           `json:"pdf" doc:"Whether the service can render PDFs"`
	AI          ai.AIAvailability `json:"ai" doc:"Which AI models are set up, by name; never an address or key"`
}

// PDFInfo is what package pdf reports about rendering.
type PDFInfo struct {
	Available bool `json:"available" doc:"Whether PDFs work; false hides the PDF tab and Print, and the browser's own print stays"`
}

type settingsOutput struct {
	Body settings
}

// nullableDay is a PATCH field for a lifetime in days, converted to Days,
// that tells apart three states a plain *int cannot: the key absent (leave
// the stored value alone),
// the key sent as null (make it permanent), and the key sent as a day count.
// encoding/json leaves a *int nil for both of the first two, which is wrong
// here - PublicShareDefaultDays and PublicShareMaxDays are settings that are
// genuinely nullable, not merely optional, so "send null to make it
// permanent again" has to be expressible once a maximum has been set.
type nullableDay struct {
	Set   bool
	Value *int
}

// UnmarshalJSON records that the key was present in the body at all, on top
// of decoding its value.
func (n *nullableDay) UnmarshalJSON(b []byte) error {
	n.Set = true
	if bytes.Equal(b, []byte("null")) {
		n.Value = nil
		return nil
	}
	var v int
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	n.Value = &v
	return nil
}

// Schema documents nullableDay as the nullable integer it behaves like over
// the wire - the shape a plain *int field would get - so the field's own
// `enum` tag still applies on top of it.
func (n nullableDay) Schema(r huma.Registry) *huma.Schema {
	s := r.Schema(reflect.TypeOf(0), true, "")
	s.Nullable = true
	return s
}

// updateSettingsInput changes the settings it names and leaves the rest.
type updateSettingsInput struct {
	Body struct {
		RecipesLockedByDefault *bool       `json:"recipesLockedByDefault,omitempty" required:"false" doc:"Lock every recipe on the default policy to its author and admins"`
		LinkPreviews           *bool       `json:"linkPreviews,omitempty" required:"false" doc:"Let a recipe link shared from the app show the recipe's title, description and cover in link previews"`
		LinkPreviewMinutes     *int        `json:"linkPreviewMinutes,omitempty" required:"false" enum:"15,60,1440" doc:"How many minutes such a link shows the recipe"`
		PublicShares           *bool       `json:"publicShares,omitempty" required:"false" doc:"Let members turn a recipe into a public, read-only link"`
		PublicShareDefaultDays nullableDay `json:"publicShareDefaultDays,omitzero" required:"false" enum:"1,7,30,365" doc:"Lifetime preselected when a member creates a public link; omitted leaves it unchanged, null makes it permanent"`
		PublicShareMaxDays     nullableDay `json:"publicShareMaxDays,omitzero" required:"false" enum:"1,7,30,365" doc:"Longest lifetime a public link may have; omitted leaves it unchanged, null removes the maximum"`
		PublicShareAttribution *bool       `json:"publicShareAttribution,omitempty" required:"false" doc:"Name Rezepte, with a link to the project, at the foot of a public share page and of a recipe card"`
		PublicShareSharer      *bool       `json:"publicShareSharer,omitempty" required:"false" doc:"Name the member who shared a recipe, by display name and an initial on their color, at the foot of its public page"`
		RecipeDigestHour       *int        `json:"recipeDigestHour,omitempty" required:"false" minimum:"0" maximum:"23" doc:"Hour, 0 to 23 in the server's time zone, of the daily new-recipes notification, by mail and push"`
	}
}

// Register installs get-settings (any session or a recipes:read token) and
// update-settings (the owner's session only).
func Register(api huma.API, svc *Service, mailEnabled func(context.Context) bool, pdfInfo func() PDFInfo, aiAvailable func(context.Context) ai.AIAvailability) {
	out := func(ctx context.Context, s Settings) *settingsOutput {
		return &settingsOutput{Body: settings{Settings: s, MailEnabled: mailEnabled(ctx), PDF: pdfInfo(), AI: aiAvailable(ctx)}}
	}
	huma.Register(api, huma.Operation{
		OperationID: "get-settings",
		Method:      http.MethodGet,
		Path:        "/api/v1/settings",
		Summary:     "Get the instance settings",
		Tags:        []string{"settings"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
	}, func(ctx context.Context, _ *struct{}) (*settingsOutput, error) {
		s, err := svc.Get(ctx)
		if err != nil {
			return nil, err
		}
		return out(ctx, s), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-settings",
		Method:      http.MethodPatch,
		Path:        "/api/v1/settings",
		Summary:     "Change the instance settings",
		Tags:        []string{"settings"},
		Security:    auth.SessionSecurity,
		Errors:      []int{403},
	}, func(ctx context.Context, in *updateSettingsInput) (*settingsOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		b := in.Body
		s, err := svc.Update(ctx, u, Patch{
			RecipesLockedByDefault: b.RecipesLockedByDefault,
			LinkPreviews:           b.LinkPreviews,
			LinkPreviewMinutes:     b.LinkPreviewMinutes,
			PublicShares:           b.PublicShares,
			PublicShareDefaultDays: Days(b.PublicShareDefaultDays),
			PublicShareMaxDays:     Days(b.PublicShareMaxDays),
			PublicShareAttribution: b.PublicShareAttribution,
			PublicShareSharer:      b.PublicShareSharer,
			RecipeDigestHour:       b.RecipeDigestHour,
		})
		if errors.Is(err, ErrOwnerRequired) {
			return nil, problem.Coded(http.StatusForbidden, problem.RoleRequired, "superadmin role required")
		}
		if errors.Is(err, ErrUnknownHour) {
			return nil, huma.Error422UnprocessableEntity(err.Error(), problem.At("body.recipeDigestHour", problem.NotOneOf, err.Error()))
		}
		if errors.Is(err, ErrUnknownLifetime) {
			return nil, huma.Error422UnprocessableEntity(err.Error(), problem.At("body.linkPreviewMinutes", problem.NotOneOf, err.Error()))
		}
		if errors.Is(err, ErrUnknownShareLifetime) {
			// The default or the maximum; the service does not say which.
			return nil, problem.Refuse(problem.NotOneOf, err.Error())
		}
		if err != nil {
			return nil, err
		}
		return out(ctx, s), nil
	})
}
