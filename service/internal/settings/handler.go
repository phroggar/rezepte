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

// UnmarshalJSON records that the key was present in the body at all, on top
// of decoding its value.
func (d *Days) UnmarshalJSON(b []byte) error {
	d.Set = true
	if bytes.Equal(b, []byte("null")) {
		d.Value = nil
		return nil
	}
	var v int
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	d.Value = &v
	return nil
}

// Schema documents Days as the nullable integer it behaves like over the
// wire - the shape a plain *int field would get - so the field's own `enum`
// tag still applies on top of it.
func (Days) Schema(r huma.Registry) *huma.Schema {
	s := r.Schema(reflect.TypeFor[int](), true, "")
	s.Nullable = true
	return s
}

// updateSettingsInput changes the settings it names and leaves the rest.
// The body embeds Patch so the API schema keeps its UpdateSettingsInputBody
// name.
type updateSettingsInput struct {
	Body struct{ Patch }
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
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		s, err := svc.Update(ctx, u, in.Body.Patch)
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
