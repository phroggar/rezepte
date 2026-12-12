package ai

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/user"
)

// AIModel is a configured model as the owner sees it; the key never leaves
// the service, only whether one is set.
type AIModel struct { //nolint:revive // the prefix is the API schema name, apart from Model
	Name        string                 `json:"name"`
	DisplayName string                 `json:"displayName" doc:"The name members see: name, else the model ID; empty while the model is not set up"`
	Set         bool                   `json:"set" doc:"Whether the model is set up: a base URL and a model ID"`
	BaseURL     string                 `json:"baseUrl"`
	Model       string                 `json:"model"`
	KeySet      bool                   `json:"keySet"`
	Local       bool                   `json:"local" doc:"True when the base URL is on the owner's own network, as in get-settings"`
	Scans       int                    `json:"scans" doc:"How many scans may run at once on this model across the instance, as the owner set it; 0 follows the address"`
	ScansAtOnce int                    `json:"scansAtOnce" doc:"The limit in effect: scans, or 1 on the owner's own network and 3 in the cloud; 0 while the model is not set up"`
	Refused     []string               `json:"refused" nullable:"false" enum:"reasoning_effort,temperature,response_format,max_tokens" doc:"Optional request fields the model's provider refused since Rezepte started; its requests go without them"`
	LastFailure recipe.OrNull[Failure] `json:"lastFailure" doc:"The last scan, refine or list write that failed on this model since Rezepte started or a model was saved; null without one"`
}

// AISettings is both models.
type AISettings struct { //nolint:revive // the prefix is the API schema name, apart from settings.Settings
	Text  AIModel `json:"text"`
	Image AIModel `json:"image"`
	// TextFrom is the model text mode goes to, as get-settings shows members.
	TextFrom string `json:"textFrom" enum:"text,image,none" doc:"The model text mode uses: its own, the image model while no text model is set up, or none"`
}

type aiOutput struct{ Body AISettings }

type aiPutInput struct {
	Kind string `path:"kind" enum:"text,image"`
	Body struct {
		Name    string  `json:"name,omitempty" maxLength:"100"`
		BaseURL string  `json:"baseUrl" minLength:"1" maxLength:"2000" doc:"An OpenAI-compatible base URL such as http://ollama:11434/v1; a trailing slash or /chat/completions is dropped, a query kept"`
		Model   string  `json:"model" minLength:"1" maxLength:"200" doc:"The provider's model id; one ending in :online, the provider's web search, is refused (not_allowed)"`
		Key     *string `json:"key,omitempty" maxLength:"1000" doc:"Omitted keeps the stored key, empty removes it"`
		KeyFrom string  `json:"keyFrom,omitempty" enum:"text,image" doc:"With key omitted, take this model's stored key instead; it goes only to that model's address"`
		Scans   int     `json:"scans,omitempty" minimum:"0" maximum:"5" doc:"How many scans may run at once on this model across the instance; omitted or 0 follows the address: 1 on the owner's own network, 3 in the cloud"`
	}
}

type aiKindInput struct {
	Kind string `path:"kind" enum:"text,image"`
}

func wire(m Model, c *Client) AIModel {
	w := AIModel{Name: m.Name, Set: m.Set(), BaseURL: m.BaseURL, Model: m.ModelID, KeySet: m.Key != "", Local: m.BaseURL != "" && isLocal(m.BaseURL), Scans: m.Scans,
		Refused: c.Refused(m), LastFailure: recipe.OrNull[Failure]{V: c.lastFailure(m)}}
	if m.Set() {
		w.DisplayName = m.Named().Name
		w.ScansAtOnce = m.ScansAtOnce()
	}
	return w
}

func body(ctx context.Context, svc *SettingsService, c *Client) (*aiOutput, error) {
	s, err := svc.Get(ctx)
	if err != nil {
		return nil, err
	}
	from := "none"
	if _, ok := s.For(ModeText); ok {
		from = string(s.kindFor(ModeText))
	}
	return &aiOutput{Body: AISettings{Text: wire(s.Text, c), Image: wire(s.Image, c), TextFrom: from}}, nil
}

// refusedSetting is the 422 for a refused address, kept key or model, of a save
// or a test alike; any other error passes.
func refusedSetting(err error) error {
	for _, r := range []struct {
		err      error
		location string
		code     problem.Code
	}{
		{ErrInvalidBaseURL, "body.baseUrl", problem.NotURL},
		{ErrKeyRequired, "body.key", problem.Required},
		{ErrWebSearch, "body.model", problem.NotAllowed},
	} {
		if errors.Is(err, r.err) {
			return huma.Error422UnprocessableEntity("validation failed", problem.At(r.location, r.code, r.err.Error()))
		}
	}
	return err
}

// RegisterSettings installs the owner's AI settings operations.
func RegisterSettings(api huma.API, svc *SettingsService, c *Client) {
	huma.Register(api, huma.Operation{
		OperationID: "get-ai-settings", Method: http.MethodGet, Path: "/api/v1/settings/ai",
		Summary: "Get the AI models", Tags: []string{"settings"},
		Security: auth.SessionSecurity, Errors: []int{401, 403},
	}, func(ctx context.Context, _ *struct{}) (*aiOutput, error) {
		if _, err := auth.RequireRole(ctx, user.RoleSuperadmin); err != nil {
			return nil, err
		}
		return body(ctx, svc, c)
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-ai-settings", Method: http.MethodPut, Path: "/api/v1/settings/ai/{kind}",
		Summary: "Configure an AI model", Tags: []string{"settings"},
		Security: auth.SessionSecurity, Errors: []int{401, 403, 422},
	}, func(ctx context.Context, in *aiPutInput) (*aiOutput, error) {
		if _, err := auth.RequireRole(ctx, user.RoleSuperadmin); err != nil {
			return nil, err
		}
		m := Model{Name: in.Body.Name, BaseURL: in.Body.BaseURL, ModelID: in.Body.Model, Scans: in.Body.Scans}
		if err := svc.Save(ctx, Kind(in.Kind), m, in.Body.Key, Kind(in.Body.KeyFrom)); err != nil {
			return nil, refusedSetting(err)
		}
		c.forget()
		return body(ctx, svc, c)
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-ai-settings", Method: http.MethodDelete, Path: "/api/v1/settings/ai/{kind}",
		Summary: "Remove an AI model", Tags: []string{"settings"},
		Security: auth.SessionSecurity, DefaultStatus: http.StatusNoContent, Errors: []int{401, 403},
	}, func(ctx context.Context, in *aiKindInput) (*struct{}, error) {
		if _, err := auth.RequireRole(ctx, user.RoleSuperadmin); err != nil {
			return nil, err
		}
		if err := svc.Clear(ctx, Kind(in.Kind)); err != nil {
			return nil, err
		}
		c.forget()
		return &struct{}{}, nil
	})
}
