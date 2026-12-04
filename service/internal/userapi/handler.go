// Package userapi exposes user management (admin only) and the people list
// (every signed-in account) over HTTP. It is a separate package because it
// needs auth.UserFrom and auth.Protected, and package auth already
// imports package user.
package userapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/avatar"
	"github.com/s-frei/rezepte/service/internal/mail"
	"github.com/s-frei/rezepte/service/internal/mealplan"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/user"
)

// UserAccount is a user as the API shows it (no secrets).
type UserAccount struct {
	ID          string      `json:"id" doc:"User id"`
	Username    string      `json:"username" doc:"Login name"`
	DisplayName string      `json:"displayName" doc:"Name shown wherever the UI names this person"`
	Role        string      `json:"role" enum:"superadmin,admin,user" doc:"Authorization role"`
	Color       string      `json:"color" enum:"amber,clay,rose,plum,sage,olive,teal,slate" doc:"Palette token identifying this person"`
	Locale      user.Locale `json:"locale" doc:"The account holder's interface language"`
	// CanSharePublicly is an admin's per-person switch; see share.
	CanSharePublicly   bool             `json:"canSharePublicly" doc:"Whether this person may create public links; their existing links pause while it is off"`
	CreatedAt          time.Time        `json:"createdAt" doc:"When the account was created"`
	AvatarID           *string          `json:"avatarId" nullable:"true" doc:"The account's picture, served at /avatars/{id}/{avatarId}.jpg; null when it has none"`
	HasPassword        bool             `json:"hasPassword" doc:"False until the person sets one through a setup link or their profile"`
	SetupLinkExpiresAt *time.Time       `json:"setupLinkExpiresAt,omitempty" doc:"When the open setup link expires; absent when none is open"`
	Email              string           `json:"email" doc:"Profile address; where setup links are mailed. Empty means none"`
	EmailVerified      bool             `json:"emailVerified" doc:"True once a provider vouched for it or the person redeemed a link mailed to it"`
	EmailConfirmation  *auth.MailWindow `json:"emailConfirmation,omitempty" doc:"The confirmation mailed to the current, unconfirmed address, open or expired; absent when none"`
	EmailSetupLink     *auth.MailWindow `json:"emailSetupLink,omitempty" doc:"The open setup link mailed to the current address, whose redeeming confirms it; absent when none"`
	LastRecipeTitle    *string          `json:"lastRecipeTitle" nullable:"true" doc:"Title of the recipe this person created that changed most recently; null when they created none; set only by list-users"`
	LastActiveAt       *time.Time       `json:"lastActiveAt" nullable:"true" doc:"When this person last signed in, used a session or an API token, up to an hour late; null when never recorded; set only by list-users"`
	HasIdentity        bool             `json:"hasIdentity" doc:"Whether the person has connected an account at the configured identity provider; false while none is configured; set only by list-users"`
}

// setupLinkBody is a freshly issued setup link, shown once.
type setupLinkBody struct {
	Path      string    `json:"path" doc:"Append to the instance's origin"`
	ExpiresAt time.Time `json:"expiresAt"`
	MailedTo  string    `json:"mailedTo,omitempty" doc:"The address the link was mailed to, or that mailing it failed for; absent when no mail was tried"`
	MailError string    `json:"mailError,omitempty" enum:"send_failed" doc:"Set when mailing to mailedTo failed; the link is still valid and shown"`
}

// UserAccountList is the response body of list-users.
type UserAccountList struct {
	Items []UserAccount `json:"items" nullable:"false"`
}

type listOutput struct {
	Body UserAccountList
}

// PersonEntry is an account as every signed-in account may see it: who takes
// part and in which role, nothing about the account itself - no language, no
// creation date. The JSON is the person a recipe's createdBy carries, plus
// the role.
type PersonEntry struct {
	ID          string  `json:"id" doc:"User id"`
	Username    string  `json:"username" doc:"Login name"`
	DisplayName string  `json:"displayName" doc:"Name shown wherever the UI names this person"`
	Color       string  `json:"color" enum:"amber,clay,rose,plum,sage,olive,teal,slate" doc:"Palette token identifying this person"`
	Role        string  `json:"role" enum:"superadmin,admin,user" doc:"Authorization role"`
	AvatarID    *string `json:"avatarId" nullable:"true" doc:"The account's picture, served at /avatars/{id}/{avatarId}.jpg; null when it has none"`
	RecipeCount int     `json:"recipeCount" doc:"Recipes this person created"`
	ListCount   int     `json:"listCount" doc:"Shopping lists this person created"`
	PlanCount   int     `json:"planCount" doc:"Meal plans this person created, not counting their personal plan"`
	// Newest created, not newest changed: the strip shows what a person added.
	LatestRecipes []LatestRecipe `json:"latestRecipes" nullable:"false" doc:"Up to four recipes this person created, newest created first; empty when they created none"`
}

// LatestRecipe is one of a person's newest recipes: enough for its link and thumbnail.
type LatestRecipe = recipe.LatestRecipe

// PersonList is the response body of list-people.
type PersonList struct {
	Items []PersonEntry `json:"items" nullable:"false"`
}

type peopleOutput struct {
	Body PersonList
}

type createInput struct {
	Body struct {
		Username    string       `json:"username" minLength:"1" maxLength:"64" pattern:"\\S"`
		Password    string       `json:"password,omitempty" minLength:"8" maxLength:"128" doc:"Omitted creates the account without a password and returns a setupLink the person uses to set their own"`
		Role        string       `json:"role" enum:"admin,user"`
		DisplayName *string      `json:"displayName,omitempty" maxLength:"64" doc:"Empty falls back to the login name"`
		Color       *string      `json:"color,omitempty" enum:"amber,clay,rose,plum,sage,olive,teal,slate" doc:"Omitted picks the least-used color"`
		Locale      *user.Locale `json:"locale,omitempty" doc:"Interface language; defaults to REZEPTE_LOCALE"`
		Email       *string      `json:"email,omitempty" maxLength:"254" doc:"Where the setup link is mailed, when mail is configured; stored unverified"`
	}
}

type userOutput struct {
	Body UserAccount
}

// CreatedUserAccount is create-user's response body: the new account, plus
// the setup link issued for it when it was created with no password. A named
// type rather than an inline struct, so the OpenAPI document names this
// schema for what it is instead of a generated "CreateOutputBody".
type CreatedUserAccount struct {
	UserAccount
	SetupLink *setupLinkBody `json:"setupLink,omitempty"`
}

type createOutput struct {
	Body CreatedUserAccount
}

type setupLinkInput struct {
	ID string `path:"id"`
}

type issueSetupLinkInput struct {
	ID   string `path:"id"`
	Body *struct {
		Mail  *bool   `json:"mail,omitempty" doc:"false issues the link without mailing it"`
		Email *string `json:"email,omitempty" maxLength:"254" doc:"Sets the person's address first - the rank rule of a password reset; a changed address is unconfirmed - and the link is mailed there, whose redemption confirms it. With mail false a changed address gets a confirmation mail instead"`
	}
}

type setupLinkOutput struct {
	Body setupLinkBody
}

type revokeSetupLinkOutput struct{}

type updateInput struct {
	ID   string `path:"id"`
	Body struct {
		Password    *string `json:"password,omitempty" minLength:"8" maxLength:"128" doc:"New password; ends all of the user's sessions and closes an open setup link"`
		Role        *string `json:"role,omitempty" enum:"admin,user"`
		DisplayName *string `json:"displayName,omitempty" maxLength:"64" doc:"Owner only"`
		Color       *string `json:"color,omitempty" enum:"amber,clay,rose,plum,sage,olive,teal,slate" doc:"Owner only"`
		// CanSharePublicly is refused for the owner's own row (the owner
		// governs public sharing for the whole instance) and for the
		// caller's own row (one admin cannot re-grant a right another admin
		// just withdrew from them).
		Email            *string `json:"email,omitempty" maxLength:"254" doc:"Same rank rule as a password reset; clears the confirmed mark when it changes and mails a confirmation; session only"`
		CanSharePublicly *bool   `json:"canSharePublicly,omitempty" doc:"Allow or withdraw creating public links; withdrawing pauses the person's existing links. Same rank rule as a password reset: only the owner reaches an admin, and nobody the owner."`
	}
}

type deleteInput struct {
	ID string `path:"id"`
}

type deleteOutput struct{}

type resendInput struct {
	ID string `path:"id"`
}

// userError maps what the user service returns for a target account: the two
// rank errors, a missing account and the profile validation failures; any
// other err comes back as it is. ErrSuperadminProtected states a fact about
// the instance that holds for every caller, which is the register
// ErrSelfDelete already uses; ErrSuperadminRequired is about who is asking.
func userError(err error) error {
	switch {
	case errors.Is(err, user.ErrSuperadminProtected):
		return problem.Coded(http.StatusConflict, problem.OwnerProtected, "the superadmin cannot be modified")
	case errors.Is(err, user.ErrSuperadminRequired):
		return problem.Coded(http.StatusForbidden, problem.RoleRequired, "superadmin role required")
	case errors.Is(err, user.ErrNotFound):
		return huma.Error404NotFound("user not found")
	}
	if mapped := auth.ProfileError(err); mapped != nil {
		return mapped
	}
	return err
}

// withMailStatus adds u's mail windows, read after any send of the request.
// A failed lookup only leaves them out: the row then offers to send a mail
// rather than claiming one went.
func withMailStatus(ctx context.Context, sessions *auth.Service, out *UserAccount, u user.User) {
	st, err := sessions.MailStatus(ctx, u)
	if err != nil {
		slog.WarnContext(ctx, "userapi: mail status lookup failed", "user", u.ID, "err", err)
	}
	out.EmailConfirmation, out.EmailSetupLink = st.Confirmation, st.SetupLink
}

func toResponse(u user.User) UserAccount {
	return UserAccount{
		ID:               u.ID,
		Username:         u.Username,
		DisplayName:      u.DisplayName,
		Role:             string(u.Role),
		Color:            string(u.Color),
		Locale:           u.Locale,
		CanSharePublicly: u.CanSharePublicly,
		CreatedAt:        u.CreatedAt,
		AvatarID:         u.AvatarID,
		HasPassword:      u.HasPassword,
		Email:            u.Email,
		EmailVerified:    u.EmailVerified,
	}
}

// Counts answers the per-person numbers, keyed by user id; a person with none
// is absent.
type Counts interface {
	RecipeCounts(context.Context) (map[string]int, error)
	ListCounts(context.Context) (map[string]int, error)
	PlanCounts(context.Context) (map[string]int, error)
	LastRecipeTitles(context.Context) (map[string]string, error)
	LatestRecipes(context.Context) (map[string][]LatestRecipe, error)
}

type counts struct {
	recipes *recipe.Service
	lists   *shopping.Service
	plans   *mealplan.Service
}

// NewCounts reads the numbers from the recipe, shopping and meal plan services.
func NewCounts(recipes *recipe.Service, lists *shopping.Service, plans *mealplan.Service) Counts {
	return counts{recipes, lists, plans}
}

func (c counts) RecipeCounts(ctx context.Context) (map[string]int, error) {
	return c.recipes.CountsByCreator(ctx)
}

func (c counts) ListCounts(ctx context.Context) (map[string]int, error) {
	return c.lists.CountsByCreator(ctx)
}

func (c counts) PlanCounts(ctx context.Context) (map[string]int, error) {
	return c.plans.CountsByCreator(ctx)
}

func (c counts) LastRecipeTitles(ctx context.Context) (map[string]string, error) {
	return c.recipes.LastTitlesByCreator(ctx)
}

func (c counts) LatestRecipes(ctx context.Context) (map[string][]LatestRecipe, error) {
	return c.recipes.LatestByCreator(ctx)
}

// Mailer is what user management needs from package mail.
type Mailer interface {
	SendInvite(context.Context, mail.Invite) error
}

// mailLink mails link to target when target has an address and mail is on,
// and records where it went: mailedTo names the address whenever a send was
// tried, mailError marks one that failed before the answer. Once the mail
// queue runs the mail goes out after the answer, and the link is marked as
// mailed only when the server accepted it: redeeming a marked link confirms
// the address. A failure is never an error here: the account and the link
// exist either way. A nil mailer is mail off, for tests that do not care.
// existing marks an account that could sign in already, whose mail does
// not say an account was created.
func mailLink(ctx context.Context, mailer Mailer, sessions *auth.Service, actor, target user.User, link auth.SetupLink, body *setupLinkBody, existing bool) {
	if mailer == nil || target.Email == "" {
		return
	}
	err := mailer.SendInvite(ctx, mail.Invite{
		To: target.Email, Name: target.DisplayName, Inviter: actor.DisplayName, InviterColor: actor.Color,
		Path: auth.SetupPath(link.Token), Locale: target.Locale, Existing: existing,
		OnSent: func(ctx context.Context) {
			// The only cost of a failed mark is that redeeming the link does
			// not verify the address. No handler gets a logger injected;
			// slog's default is main's logger.
			if err := sessions.MarkSetupLinkSent(ctx, link.Token, target.Email); err != nil {
				slog.WarnContext(ctx, "auth: mark setup link sent failed", "user", target.ID, "err", err)
			}
		},
	})
	if errors.Is(err, mail.ErrDisabled) {
		return
	}
	if err != nil && !errors.Is(err, mail.ErrSend) {
		// Not a delivery failure (settings lookup, rendering): nothing was sent.
		slog.WarnContext(ctx, "mail: invite failed", "user", target.ID, "err", err)
		return
	}
	body.MailedTo = target.Email
	if err != nil {
		body.MailError = "send_failed"
	}
}

// canSignIn picks the invitation's copy: an account with a way in already
// (auth.Service.CanSignIn) gets a setup link, not an account. A failed
// lookup counts as no, which only picks the copy.
func canSignIn(ctx context.Context, sessions *auth.Service, u user.User) bool {
	ok, err := sessions.CanSignIn(ctx, u.ID)
	if err != nil {
		slog.WarnContext(ctx, "setup link mail: credential lookup failed", "user", u.ID, "err", err)
	}
	return ok
}

// adminName is who a mail about target names as having changed it: actor's
// display name, empty when actor is target.
func adminName(actor, target user.User) string {
	if actor.ID == target.ID {
		return ""
	}
	return actor.DisplayName
}

// Register installs list, create, update and delete for users, which require
// an admin, and list-people, which any signed-in account may read. avatars
// removes a deleted account's pictures. issuer answers the OIDC issuer in
// force for a request, empty when OIDC is off (a nil issuer: always off):
// list-users reports hasIdentity only for an identity there, the one sign-in
// and disconnect use. counts feeds the recipe and list numbers; nil is zeros.
func Register(api huma.API, users *user.Service, sessions *auth.Service, avatars *avatar.Service, issuer func(context.Context) string, mailer Mailer, counts Counts) {
	huma.Register(api, huma.Operation{
		OperationID: "list-people",
		Method:      http.MethodGet,
		Path:        "/api/v1/people",
		Summary:     "List people",
		Description: "Every account's login name, display name, color, role, recipe, shopping-list and meal-plan counts and newest recipes, readable by any signed-in account so everyone can see who takes part. Managing accounts, and their language and creation date, is /api/v1/users, which requires an admin.",
		Tags:        []string{"users"},
		Security:    auth.Protected(auth.ScopeUsersRead),
		Errors:      []int{401},
	}, func(ctx context.Context, _ *struct{}) (*peopleOutput, error) {
		if _, ok := auth.UserFrom(ctx); !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		list, err := users.List(ctx)
		if err != nil {
			return nil, err
		}
		recipes, lists, plans := map[string]int{}, map[string]int{}, map[string]int{}
		latest := map[string][]LatestRecipe{}
		if counts != nil {
			if latest, err = counts.LatestRecipes(ctx); err != nil {
				return nil, err
			}
			if recipes, err = counts.RecipeCounts(ctx); err != nil {
				return nil, err
			}
			if lists, err = counts.ListCounts(ctx); err != nil {
				return nil, err
			}
			if plans, err = counts.PlanCounts(ctx); err != nil {
				return nil, err
			}
		}
		items := make([]PersonEntry, 0, len(list))
		for _, u := range list {
			items = append(items, PersonEntry{
				ID:          u.ID,
				Username:    u.Username,
				DisplayName: u.DisplayName,
				Color:       string(u.Color),
				Role:        string(u.Role),
				AvatarID:    u.AvatarID,
				RecipeCount: recipes[u.ID],
				ListCount:   lists[u.ID],
				PlanCount:   plans[u.ID],
				// Never null on the wire: a person without recipes has [].
				LatestRecipes: append([]LatestRecipe{}, latest[u.ID]...),
			})
		}
		return &peopleOutput{Body: PersonList{Items: items}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-users",
		Method:      http.MethodGet,
		Path:        "/api/v1/users",
		Summary:     "List users",
		Tags:        []string{"users"},
		Security:    auth.Protected(auth.ScopeUsersRead),
		Errors:      []int{401, 403},
	}, func(ctx context.Context, _ *struct{}) (*listOutput, error) {
		if _, err := auth.RequireRole(ctx, user.RoleAdmin); err != nil {
			return nil, err
		}
		list, err := users.List(ctx)
		if err != nil {
			return nil, err
		}
		statuses, err := sessions.MailStatuses(ctx, list)
		if err != nil {
			return nil, err
		}
		open, err := sessions.OpenSetupLinks(ctx)
		if err != nil {
			return nil, err
		}
		linked := map[string]bool{}
		if issuer != nil {
			if iss := issuer(ctx); iss != "" {
				if linked, err = users.LinkedUserIDs(ctx, iss); err != nil {
					return nil, err
				}
			}
		}
		titles := map[string]string{}
		if counts != nil {
			if titles, err = counts.LastRecipeTitles(ctx); err != nil {
				return nil, err
			}
		}
		items := make([]UserAccount, 0, len(list))
		for _, u := range list {
			item := toResponse(u)
			if t, ok := titles[u.ID]; ok {
				item.LastRecipeTitle = &t
			}
			item.LastActiveAt = u.LastActiveAt
			item.HasIdentity = linked[u.ID]
			if expires, ok := open[u.ID]; ok {
				item.SetupLinkExpiresAt = &expires
			}
			item.EmailConfirmation, item.EmailSetupLink = statuses[u.ID].Confirmation, statuses[u.ID].SetupLink
			items = append(items, item)
		}
		return &listOutput{Body: UserAccountList{Items: items}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "create-user",
		Method:        http.MethodPost,
		Path:          "/api/v1/users",
		Summary:       "Create a user",
		Tags:          []string{"users"},
		Security:      auth.Protected(auth.ScopeUsersWrite),
		DefaultStatus: http.StatusCreated,
		Errors:        []int{401, 403, 409, 422, 503},
	}, func(ctx context.Context, in *createInput) (*createOutput, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		// Create carries no authorization check of its own - that is what
		// lets the bootstrap path write the one superadmin row - so the rank
		// rule for a brand new account is checked here, where there is a
		// requested role but no target row to read.
		if err := user.GuardTarget(actor.Role, user.Role(in.Body.Role)); err != nil {
			return nil, userError(err)
		}
		// Counted in characters, as huma counts minLength on update-user.
		if in.Body.Password != "" && utf8.RuneCountInString(in.Body.Password) < 8 {
			return nil, huma.Error422UnprocessableEntity("validation failed", problem.Limited("body.password", problem.TooShort, 8, "password is shorter than 8 characters"))
		}
		// A setup link is handed over through the admin UI, which an API
		// token has no dialog to show; nothing would ever redeem it, so a
		// token creating a user has to choose a password like the old form
		// did.
		if in.Body.Password == "" && auth.ViaToken(ctx) {
			return nil, huma.Error422UnprocessableEntity("validation failed", problem.At("body.password", problem.Required, "a password is required when creating an account with an API token"))
		}
		params := user.CreateParams{
			Username: in.Body.Username,
			Password: in.Body.Password,
			Role:     user.Role(in.Body.Role),
		}
		if in.Body.DisplayName != nil {
			params.DisplayName = *in.Body.DisplayName
		}
		if in.Body.Color != nil {
			params.Color = user.Color(*in.Body.Color)
		}
		if in.Body.Locale != nil {
			params.Locale = *in.Body.Locale
		}
		if in.Body.Email != nil {
			params.Email = *in.Body.Email
		}
		u, err := users.Create(ctx, params)
		if errors.Is(err, user.ErrUsernameTaken) {
			return nil, huma.Error409Conflict("username already taken", problem.At("body.username", problem.Taken, "username already taken"))
		}
		if errors.Is(err, user.ErrInvalidUsername) {
			return nil, huma.Error422UnprocessableEntity("validation failed", problem.At("body.username", problem.Blank, "username must not be empty"))
		}
		if mapped := auth.ProfileError(err); mapped != nil {
			return nil, mapped
		}
		if mapped := auth.BusyError(err); mapped != nil {
			return nil, mapped
		}
		if err != nil {
			return nil, err
		}
		out := &createOutput{}
		out.Body.UserAccount = toResponse(u)
		// With a password nothing mails a link, so the address is confirmed
		// by its own mail; a mailed setup link confirms it when redeemed.
		if in.Body.Password != "" {
			sessions.ConfirmChangedAddress(ctx, user.User{}, u, actor.DisplayName)
		}
		if in.Body.Password == "" {
			link, err := sessions.IssueSetupLink(ctx, actor, u.ID)
			if err != nil {
				return nil, err
			}
			body := setupLinkBody{Path: auth.SetupPath(link.Token), ExpiresAt: link.ExpiresAt}
			mailLink(ctx, mailer, sessions, actor, u, link, &body, false)
			out.Body.SetupLink = &body
			out.Body.SetupLinkExpiresAt = &link.ExpiresAt
		}
		withMailStatus(ctx, sessions, &out.Body.UserAccount, u)
		return out, nil
	})
	auth.DeclareRetryAfter(api, http.MethodPost, "/api/v1/users", http.StatusServiceUnavailable)

	huma.Register(api, huma.Operation{
		OperationID:   "issue-setup-link",
		Method:        http.MethodPost,
		Path:          "/api/v1/users/{id}/setup-link",
		Summary:       "Issue a one-time setup link for a user, replacing any open one",
		Tags:          []string{"users"},
		Security:      auth.SessionSecurity,
		DefaultStatus: http.StatusCreated,
		Errors:        []int{401, 403, 404, 409, 422},
	}, func(ctx context.Context, in *issueSetupLinkInput) (*setupLinkOutput, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		var before, after user.User
		if in.Body != nil && in.Body.Email != nil {
			before, err = users.ByID(ctx, in.ID)
			if err := userError(err); err != nil {
				return nil, err
			}
			after, err = users.SetEmail(ctx, actor, in.ID, *in.Body.Email)
			if err := userError(err); err != nil {
				return nil, err
			}
			// The address is written: the old one hears now, whatever fails
			// below.
			sessions.EmailChanged(ctx, before, after, adminName(actor, after))
		}
		link, err := sessions.IssueSetupLink(ctx, actor, in.ID)
		if err := userError(err); err != nil {
			return nil, err
		}
		body := setupLinkBody{Path: auth.SetupPath(link.Token), ExpiresAt: link.ExpiresAt}
		if in.Body == nil || in.Body.Mail == nil || *in.Body.Mail {
			// The mailed link confirms the new address.
			mailLink(ctx, mailer, sessions, actor, link.Target, link, &body, canSignIn(ctx, sessions, link.Target))
		} else {
			// No link went to a new address, so nothing else would confirm it.
			sessions.ConfirmNewAddress(ctx, before, after, adminName(actor, after))
		}
		return &setupLinkOutput{Body: body}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "resend-user-email-confirmation",
		Method:        http.MethodPost,
		Path:          "/api/v1/users/{id}/email/confirmation",
		Summary:       "Mail a new confirmation link for another user's address",
		Description:   "The mail names the admin. Shares the account's one-minute limit with the holder's own resend-email-confirmation, which is the operation for one's own address. 409 when there is no unconfirmed address, mail is off, the target is oneself or the superadmin.",
		Tags:          []string{"users"},
		Security:      auth.SessionSecurity,
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{401, 403, 404, 409, 429, 502},
	}, func(ctx context.Context, in *resendInput) (*struct{}, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		target, err := users.ByID(ctx, in.ID)
		if err := userError(err); err != nil {
			return nil, err
		}
		if target.ID == actor.ID {
			return nil, problem.Coded(http.StatusConflict, problem.OwnAddress, "use resend-email-confirmation for your own address")
		}
		if err := user.GuardTarget(actor.Role, target.Role); err != nil {
			return nil, userError(err)
		}
		return nil, auth.ResendError(sessions.ResendConfirmation(ctx, target, adminName(actor, target)))
	})
	auth.DeclareRetryAfter(api, http.MethodPost, "/api/v1/users/{id}/email/confirmation", http.StatusTooManyRequests)

	huma.Register(api, huma.Operation{
		OperationID:   "revoke-setup-link",
		Method:        http.MethodDelete,
		Path:          "/api/v1/users/{id}/setup-link",
		Summary:       "Revoke a user's open setup link",
		Tags:          []string{"users"},
		Security:      auth.SessionSecurity,
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{401, 403, 404, 409},
	}, func(ctx context.Context, in *setupLinkInput) (*revokeSetupLinkOutput, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		err = sessions.RevokeSetupLink(ctx, actor, in.ID)
		if err := userError(err); err != nil {
			return nil, err
		}
		return &revokeSetupLinkOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-user",
		Method:      http.MethodPatch,
		Path:        "/api/v1/users/{id}",
		Summary:     "Change a user's role, profile or public sharing, and/or reset the password",
		Tags:        []string{"users"},
		Security:    auth.Protected(auth.ScopeUsersWrite),
		Errors:      []int{401, 403, 404, 409, 422, 503},
	}, func(ctx context.Context, in *updateInput) (*userOutput, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		hasProfile := in.Body.DisplayName != nil || in.Body.Color != nil
		if in.Body.Password == nil && in.Body.Role == nil && !hasProfile && in.Body.CanSharePublicly == nil && in.Body.Email == nil {
			return nil, problem.Refuse(problem.NothingToChange, "nothing to change")
		}
		// An address is where part 2 sends password resets, so like the reset
		// it is session-only. Checked first, before anything is written.
		if in.Body.Email != nil && auth.ViaToken(ctx) {
			return nil, huma.Error422UnprocessableEntity("validation failed", problem.At("body.email", problem.NotAllowed, "an address can only be set from a signed-in session"))
		}
		// Renaming somebody is not administration, so it is the owner's alone -
		// a different rule from GuardTarget, which still decides the role
		// change and the password reset below.
		if hasProfile {
			if err := user.GuardProfileEdit(actor.Role); err != nil {
				return nil, userError(err)
			}
		}
		// Every value is checked before the first write, so a refused field
		// leaves nothing half-written.
		update := user.ProfileUpdate{DisplayName: in.Body.DisplayName, Email: in.Body.Email}
		if in.Body.Color != nil {
			c := user.Color(*in.Body.Color)
			update.Color = &c
		}
		if mapped := auth.ProfileError(update.Validate()); mapped != nil {
			return nil, mapped
		}
		var u user.User
		if in.Body.Role != nil {
			u, err = users.SetRole(ctx, actor, in.ID, user.Role(*in.Body.Role))
		} else {
			u, err = users.ByID(ctx, in.ID)
		}
		if err := userError(err); err != nil {
			return nil, err
		}
		// It follows GuardTarget like the role change above, the address and
		// the password reset below, so none of them can land while another is
		// refused.
		if in.Body.CanSharePublicly != nil {
			u, err = users.SetCanSharePublicly(ctx, actor, in.ID, *in.Body.CanSharePublicly)
			if err := userError(err); err != nil {
				return nil, err
			}
		}
		before := u
		if in.Body.Email != nil {
			u, err = users.SetEmail(ctx, actor, in.ID, *in.Body.Email)
			if err := userError(err); err != nil {
				return nil, err
			}
			// The address is written: the old one hears and the new one gets
			// its confirmation now, so a later step that fails (a full argon2
			// queue answers 503) cannot leave the change unannounced.
			sessions.ConfirmChangedAddress(ctx, before, u, adminName(actor, u))
		}
		if hasProfile {
			u, err = users.SetProfile(ctx, in.ID, user.ProfileUpdate{DisplayName: update.DisplayName, Color: update.Color})
			if err := userError(err); err != nil {
				return nil, err
			}
		}
		if in.Body.Password != nil {
			if err := users.SetPassword(ctx, actor, in.ID, *in.Body.Password); err != nil {
				return nil, userError(err)
			}
			// The password is written: the notice goes even if ending
			// sessions fails. It goes to the address confirmed before this
			// request, since a new one set above is not confirmed yet. GuardTarget
			// refuses every self-target, so the actor is always someone else.
			sessions.PasswordChanged(ctx, before, mail.OriginAdmin, actor.DisplayName)
			// A reset means the old credential is compromised or forgotten:
			// every device logged in with it goes.
			if err := sessions.DeleteUserSessionsExcept(ctx, in.ID, ""); err != nil {
				return nil, err
			}
		}
		out := &userOutput{Body: toResponse(u)}
		withMailStatus(ctx, sessions, &out.Body, u)
		return out, nil
	})
	auth.DeclareRetryAfter(api, http.MethodPatch, "/api/v1/users/{id}", http.StatusServiceUnavailable)

	huma.Register(api, huma.Operation{
		OperationID:   "delete-user",
		Method:        http.MethodDelete,
		Path:          "/api/v1/users/{id}",
		Summary:       "Delete a user",
		Tags:          []string{"users"},
		Security:      auth.Protected(auth.ScopeUsersWrite),
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{401, 403, 404, 409},
	}, func(ctx context.Context, in *deleteInput) (*deleteOutput, error) {
		actor, err := auth.RequireRole(ctx, user.RoleAdmin)
		if err != nil {
			return nil, err
		}
		err = users.Delete(ctx, actor, in.ID)
		if errors.Is(err, user.ErrSelfDelete) {
			return nil, problem.Coded(http.StatusConflict, problem.CannotDeleteSelf, "cannot delete yourself")
		}
		if err := userError(err); err != nil {
			return nil, err
		}
		// The row is gone, so nothing names the files any more; a leftover
		// would only cost disk, never leak, which is why a failure here does
		// not fail the delete.
		_ = avatars.RemoveAll(in.ID)
		return &deleteOutput{}, nil
	})
}
