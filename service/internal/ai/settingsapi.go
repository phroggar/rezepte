package ai

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/user"
)

// AIModel is a configured model as the owner sees it; the key never leaves
// the service, only whether one is set.
type AIModel struct { //nolint:revive // the prefix is the API schema name, apart from Model
	Name    string `json:"name"`
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model"`
	KeySet  bool   `json:"keySet"`
	Local   bool   `json:"local" doc:"True when the base URL is on the owner's own network, as in get-settings"`
}

// AISettings is both models.
type AISettings struct { //nolint:revive // the prefix is the API schema name, apart from settings.Settings
	Text  AIModel `json:"text"`
	Image AIModel `json:"image"`
}

type aiOutput struct{ Body AISettings }

type aiPutInput struct {
	Kind string `path:"kind" enum:"text,image"`
	Body struct {
		Name    string  `json:"name,omitempty" maxLength:"100"`
		BaseURL string  `json:"baseUrl" minLength:"1" maxLength:"2000" doc:"An OpenAI-compatible base URL such as http://box:11434/v1; a trailing slash or /chat/completions is dropped, a query kept"`
		Model   string  `json:"model" minLength:"1" maxLength:"200"`
		Key     *string `json:"key,omitempty" maxLength:"1000" doc:"Omitted keeps the stored key, empty removes it"`
	}
}

type aiKindInput struct {
	Kind string `path:"kind" enum:"text,image"`
}

func wire(m Model) AIModel {
	return AIModel{Name: m.Name, BaseURL: m.BaseURL, Model: m.ModelID, KeySet: m.Key != "", Local: m.BaseURL != "" && isLocal(m.BaseURL)}
}

func body(ctx context.Context, svc *SettingsService) (*aiOutput, error) {
	s, err := svc.Get(ctx)
	if err != nil {
		return nil, err
	}
	return &aiOutput{Body: AISettings{Text: wire(s.Text), Image: wire(s.Image)}}, nil
}

// RegisterSettings installs the owner's AI settings operations.
func RegisterSettings(api huma.API, svc *SettingsService) {
	huma.Register(api, huma.Operation{
		OperationID: "get-ai-settings", Method: http.MethodGet, Path: "/api/v1/settings/ai",
		Summary: "Get the AI models", Tags: []string{"settings"},
		Security: auth.SessionSecurity, Errors: []int{401, 403},
	}, func(ctx context.Context, _ *struct{}) (*aiOutput, error) {
		if _, err := auth.RequireRole(ctx, user.RoleSuperadmin); err != nil {
			return nil, err
		}
		return body(ctx, svc)
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-ai-settings", Method: http.MethodPut, Path: "/api/v1/settings/ai/{kind}",
		Summary: "Configure an AI model", Tags: []string{"settings"},
		Security: auth.SessionSecurity, Errors: []int{401, 403, 422},
	}, func(ctx context.Context, in *aiPutInput) (*aiOutput, error) {
		if _, err := auth.RequireRole(ctx, user.RoleSuperadmin); err != nil {
			return nil, err
		}
		m := Model{Name: in.Body.Name, BaseURL: in.Body.BaseURL, ModelID: in.Body.Model}
		if err := svc.Save(ctx, Kind(in.Kind), m, in.Body.Key); err != nil {
			if errors.Is(err, ErrInvalidBaseURL) {
				return nil, huma.Error422UnprocessableEntity("validation failed", problem.At("body.baseUrl", problem.NotURL, err.Error()))
			}
			if errors.Is(err, ErrKeyRequired) {
				return nil, huma.Error422UnprocessableEntity("validation failed", problem.At("body.key", problem.Required, ErrKeyRequired.Error()))
			}
			return nil, err
		}
		return body(ctx, svc)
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
		return &struct{}{}, nil
	})
}
