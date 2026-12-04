package oidc

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/user"
)

// ProviderInfo is get-oidc's response body: whether this instance offers
// sign-in through an identity provider, and the provider's name for the
// button. A named type rather than an inline struct, so the OpenAPI
// document names this schema for what it is instead of a generated
// "ConfigOutputBody". Not called Config: the package already has one, the
// server-side settings this type is derived from.
type ProviderInfo struct {
	Enabled bool   `json:"enabled" doc:"Whether this instance offers sign-in through an identity provider"`
	Name    string `json:"name,omitempty" doc:"The provider's name for the button; absent when disabled"`
}

type configOutput struct {
	Body ProviderInfo
}

// LinkedIdentity is get-own-identity's response body: when the current
// account was connected to the identity provider.
type LinkedIdentity struct {
	LinkedAt time.Time `json:"linkedAt" doc:"When the account was connected to the provider"`
}

type identityOutput struct {
	Body LinkedIdentity
}

// Register installs get-oidc, the two steps of the flow, the own-identity
// operations and an admin's unlink-user-identity. Each asks l for the
// provider in force; while there is none they answer enabled:false and 404,
// and the OpenAPI document never depends on configuration.
func Register(api huma.API, l *Login) {
	huma.Register(api, huma.Operation{
		OperationID: "get-oidc",
		Method:      http.MethodGet,
		Path:        "/api/v1/auth/oidc",
		Summary:     "Tell whether sign-in through an identity provider is offered",
		Description: "Public: the login page asks before anyone is signed in. The flow itself runs through POST /api/v1/auth/oidc/start, a form post the browser follows to the provider.",
		Tags:        []string{"auth"},
	}, func(ctx context.Context, _ *struct{}) (*configOutput, error) {
		out := &configOutput{}
		if cfg, ok := l.settings.active(ctx); ok {
			out.Body.Enabled, out.Body.Name = true, cfg.Name
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-own-identity",
		Method:      http.MethodGet,
		Path:        "/api/v1/auth/me/identity",
		Summary:     "Tell whether the current account is connected to the identity provider",
		Tags:        []string{"auth"},
		Security:    auth.SessionSecurity,
		Errors:      []int{401, 404},
	}, func(ctx context.Context, _ *struct{}) (*identityOutput, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		cfg, ok := l.settings.active(ctx)
		if !ok {
			return nil, huma.Error404NotFound("no identity connected")
		}
		at, err := l.users.IdentityLinkedAt(ctx, u.ID, cfg.Issuer)
		if errors.Is(err, user.ErrNotFound) {
			return nil, huma.Error404NotFound("no identity connected")
		}
		if err != nil {
			return nil, err
		}
		out := &identityOutput{}
		out.Body.LinkedAt = at
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "unlink-own-identity",
		Method:        http.MethodDelete,
		Path:          "/api/v1/auth/me/identity",
		Summary:       "Disconnect the current account from the identity provider",
		Description:   "Ends every other session of the account; the session making the call stays valid. Refused with 409 while the account has no password: it would have no way left to sign in.",
		Tags:          []string{"auth"},
		Security:      auth.SessionSecurity,
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{401, 404, 409},
	}, func(ctx context.Context, in *sessionInput) (*struct{}, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		cfg, ok := l.settings.active(ctx)
		if !ok {
			return nil, huma.Error404NotFound("no identity connected")
		}
		err = l.users.UnlinkIdentity(ctx, u.ID, cfg.Issuer)
		switch {
		case errors.Is(err, user.ErrLastCredential):
			return nil, problem.Coded(http.StatusConflict, problem.NeedsPassword, "set a password before disconnecting")
		case errors.Is(err, user.ErrNotFound):
			return nil, huma.Error404NotFound("no identity connected")
		case err != nil:
			return nil, err
		}
		// A credential change: other devices signed in with it go.
		if err := l.sessions.DeleteUserSessionsExcept(ctx, u.ID, in.Cookie); err != nil {
			return nil, err
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "unlink-user-identity",
		Method:        http.MethodDelete,
		Path:          "/api/v1/users/{id}/identity",
		Summary:       "Disconnect a user from the identity provider",
		Description:   "Admin only, under the rank rule of a password reset. Ends every session of the user. Allowed even when the user has no password; issue a setup link afterwards so they can sign in again.",
		Tags:          []string{"users"},
		Security:      auth.SessionSecurity,
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{401, 403, 404, 409},
	}, func(ctx context.Context, in *userInput) (*struct{}, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		cfg, ok := l.settings.active(ctx)
		if !ok {
			return nil, huma.Error404NotFound("no identity connected")
		}
		err = l.users.RemoveIdentity(ctx, actor, in.ID, cfg.Issuer)
		switch {
		case errors.Is(err, user.ErrSuperadminProtected):
			return nil, problem.Coded(http.StatusConflict, problem.OwnerProtected, "the superadmin cannot be modified")
		case errors.Is(err, user.ErrSuperadminRequired):
			return nil, problem.Coded(http.StatusForbidden, problem.RoleRequired, "superadmin role required")
		case errors.Is(err, user.ErrNotFound):
			return nil, huma.Error404NotFound("no identity connected")
		case err != nil:
			return nil, err
		}
		if err := l.sessions.DeleteUserSessionsExcept(ctx, in.ID, ""); err != nil {
			return nil, err
		}
		return nil, nil
	})

	// Both steps answer a browser navigation with a 303, never JSON, so they
	// stream: the handler writes the redirect and its cookies itself.
	step := func(serve func(*Login, Config, http.ResponseWriter, *http.Request)) func(context.Context, *struct{}) (*huma.StreamResponse, error) {
		return func(ctx context.Context, _ *struct{}) (*huma.StreamResponse, error) {
			cfg, ok := l.settings.active(ctx)
			if !ok {
				return nil, huma.Error404NotFound("sign-in through an identity provider is not configured")
			}
			return &huma.StreamResponse{Body: func(ctx huma.Context) {
				r, w := humago.Unwrap(ctx)
				serve(l, cfg, w, r)
			}}, nil
		}
	}
	huma.Register(api, huma.Operation{
		OperationID:   "start-oidc",
		Method:        http.MethodPost,
		Path:          "/api/v1/auth/oidc/start",
		Summary:       "Start signing in through the identity provider",
		Description:   "A form post (application/x-www-form-urlencoded) the browser follows: intent is login, link (connect the signed-in account) or setup (finish an account through its setup link, passed as setup); next is the SPA path to return to. Answers 303 to the provider, or back to the SPA with ?oidc=failed.",
		Tags:          []string{"auth"},
		DefaultStatus: http.StatusSeeOther,
		Errors:        []int{404},
	}, step((*Login).start))
	huma.Register(api, huma.Operation{
		OperationID:   "finish-oidc",
		Method:        http.MethodGet,
		Path:          "/api/v1/auth/oidc/callback",
		Summary:       "Finish signing in through the identity provider",
		Description:   "The redirect URI the provider sends the browser back to with code and state. Answers 303 into the SPA: signed in, connected, or with ?oidc=unlinked|taken|linked|failed.",
		Tags:          []string{"auth"},
		DefaultStatus: http.StatusSeeOther,
		Errors:        []int{404},
	}, step((*Login).callback))
}

type sessionInput struct {
	Cookie string `cookie:"rezepte_session"`
}

type userInput struct {
	ID string `path:"id" doc:"User id"`
}
