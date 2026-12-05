// Package oidc signs people in through one OpenID Connect provider. A login
// ends in an ordinary Rezepte session (auth.Service.StartSession); the
// provider is only asked who someone is, never what they may do.
package oidc

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	gooidc "github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/mail"
	"github.com/s-frei/rezepte/service/internal/sign"
	"github.com/s-frei/rezepte/service/internal/user"
)

// Config is the provider an instance signs in with. Identities are stored and
// looked up under Issuer, never under an ID token's iss: go-oidc accepts
// Google's scheme-less "accounts.google.com" for "https://accounts.google.com",
// and one person must not end up under two keys.
type Config struct {
	PublicURL, Issuer, ClientID, ClientSecret, Name string
	// CreateAccounts lets a first sign-in create the account; AllowUnverifiedEmail
	// accepts an email the provider has not verified (only with CreateAccounts).
	CreateAccounts, AllowUnverifiedEmail bool
}

// Login runs the authorization code flow against the provider in force,
// which it asks settings for on every request.
type Login struct {
	settings *Settings
	sessions *auth.Service
	users    *user.Service
	device   *auth.Device
	secure   bool
	flowSign *sign.Signer // signs the flow cookie, under a key per process
	client   *http.Client
	logger   *slog.Logger

	mu             sync.Mutex
	provider       *gooidc.Provider // discovered lazily; nil until the first success
	providerIssuer string           // the issuer provider was discovered at
}

const (
	flowCookie = "rezepte_oidc"
	flowPath   = "/api/v1/auth/oidc/"
	flowTTL    = 10 * time.Minute
	// maxNext keeps the sealed flow well under a browser's 4 KB cookie limit;
	// a longer next (a long text shared while signed out) falls back to /.
	maxNext = 1024
)

// The intents a flow can have: sign in, connect the signed-in account, or
// finish an account through its setup link.
const (
	intentLogin = "login"
	intentLink  = "link"
	intentSetup = "setup"
)

// flow is what the browser carries from start to callback.
type flow struct {
	State, Nonce, Verifier, Intent, Next string
	// Issuer is the provider the flow started at; the callback refuses it
	// once another one is in force.
	Issuer string
	UserID string `json:",omitempty"` // intent link: who started it
	// Setup is the setup link's hash (auth.SetupLinkHash), enough to peek
	// and consume the link at the end; the raw token never enters the cookie.
	Setup string `json:",omitempty"`
}

// New returns a Login for the provider settings resolve, also while there is
// none, so one can be configured later without a restart. It does not
// contact the provider: discovery runs on the first start, so an unreachable
// provider never stops Rezepte from starting, and password login keeps
// working without it.
func New(settings *Settings, sessions *auth.Service, users *user.Service, device *auth.Device, secureCookies bool) *Login {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	return &Login{
		settings: settings, sessions: sessions, users: users, device: device, secure: secureCookies, flowSign: sign.New(key, "rezepte oidc flow"),
		client: &http.Client{Timeout: 10 * time.Second},
		logger: slog.Default(),
	}
}

// ctx carries the timeout client go-oidc and oauth2 read from the context.
func (l *Login) ctx(r *http.Request) context.Context {
	return gooidc.ClientContext(r.Context(), l.client)
}

// discover returns the provider cached for issuer or runs discovery; another
// issuer than the cached one discovers anew. A failure is not cached, so the
// next request tries again.
func (l *Login) discover(ctx context.Context, issuer string) (*gooidc.Provider, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.provider != nil && l.providerIssuer == issuer {
		return l.provider, nil
	}
	// The provider keeps the client from this context for its key set, but
	// not the request's cancellation.
	p, err := gooidc.NewProvider(ctx, issuer)
	if err != nil {
		return nil, fmt.Errorf("discover %s: %w", issuer, err)
	}
	l.provider, l.providerIssuer = p, issuer
	return p, nil
}

// oauth asks for profile (name, preferred_username) only when a sign-in may
// create an account: nothing else reads them.
func oauth(cfg Config, p *gooidc.Provider) *oauth2.Config {
	scopes := []string{gooidc.ScopeOpenID, "email"}
	if cfg.CreateAccounts {
		scopes = append(scopes, "profile")
	}
	return &oauth2.Config{
		ClientID:     cfg.ClientID,
		ClientSecret: cfg.ClientSecret,
		Endpoint:     p.Endpoint(),
		RedirectURL:  cfg.PublicURL + "/api/v1/auth/oidc/callback",
		Scopes:       scopes,
	}
}

// page is the SPA page a flow of intent returns to when it fails.
func page(intent string) string {
	switch intent {
	case intentLink:
		return "/settings"
	case intentSetup:
		return "/welcome"
	}
	return "/login"
}

func (l *Login) start(cfg Config, w http.ResponseWriter, r *http.Request) {
	ctx := l.ctx(r)
	f := flow{Intent: r.PostFormValue("intent"), Next: r.PostFormValue("next"), Issuer: cfg.Issuer}
	if len(f.Next) > maxNext {
		f.Next = "/"
	}
	switch f.Intent {
	case intentLogin:
	case intentLink:
		c, err := r.Cookie(auth.CookieName)
		if err != nil {
			redirect(w, r, "/login?next=/settings")
			return
		}
		v, err := l.sessions.Authenticate(ctx, c.Value)
		if err != nil && !auth.CredentialRefused(err) {
			auth.InternalError(w, r, err)
			return
		}
		if err != nil {
			redirect(w, r, "/login?next=/settings")
			return
		}
		f.UserID = v.User.ID
	case intentSetup:
		// PeekSetupLinkByHash refuses a reset link, so this flow only ever finishes a setup link.
		f.Setup = auth.SetupLinkHash(r.PostFormValue("setup"))
		if _, err := l.sessions.PeekSetupLinkByHash(ctx, f.Setup); err != nil {
			l.fail(w, r, intentSetup, "setup link not open", err)
			return
		}
	default:
		l.fail(w, r, intentLogin, "unknown intent", nil)
		return
	}
	p, err := l.discover(ctx, cfg.Issuer)
	if err != nil {
		l.fail(w, r, f.Intent, "provider unavailable", err)
		return
	}
	f.State, f.Nonce, f.Verifier = rand.Text(), rand.Text(), oauth2.GenerateVerifier()
	opts := []oauth2.AuthCodeOption{oauth2.S256ChallengeOption(f.Verifier), gooidc.Nonce(f.Nonce)}
	// Someone signs in on a device someone else uses - on top of a valid
	// session, or after a sign-out that left people on the device - whom a
	// provider that remembers the first must let pick.
	active, err := l.sessions.ActiveUserID(ctx, cookie(r, auth.CookieName))
	if err != nil {
		l.logger.Debug("oidc: peek session", "err", err)
	}
	if f.Intent != intentLink && (active != "" || len(l.device.Parse(cookie(r, auth.AccountsCookieName))) > 0) {
		opts = append(opts, oauth2.SetAuthURLParam("prompt", "select_account"))
	}
	authURL := oauth(cfg, p).AuthCodeURL(f.State, opts...)
	c := l.flowCookie(l.seal(f), int(flowTTL.Seconds()))
	http.SetCookie(w, &c)
	redirect(w, r, authURL)
}

func (l *Login) callback(cfg Config, w http.ResponseWriter, r *http.Request) {
	// Whatever happens next, this flow is over: its cookie goes first.
	gone := l.flowCookie("", -1)
	http.SetCookie(w, &gone)

	ctx := l.ctx(r)
	c, err := r.Cookie(flowCookie)
	if err != nil {
		l.fail(w, r, intentLogin, "no flow cookie", nil)
		return
	}
	f, ok := l.open(c.Value)
	if !ok {
		l.fail(w, r, intentLogin, "flow cookie invalid or expired", nil)
		return
	}
	q := r.URL.Query()
	if e := q.Get("error"); e != "" {
		l.fail(w, r, f.Intent, "provider answered with an error", errors.New(e))
		return
	}
	if subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(f.State)) != 1 {
		l.fail(w, r, f.Intent, "state mismatch", nil)
		return
	}
	// The owner switched providers since this flow started.
	if f.Issuer != cfg.Issuer {
		l.fail(w, r, f.Intent, "issuer changed", nil)
		return
	}
	p, err := l.discover(ctx, cfg.Issuer)
	if err != nil {
		l.fail(w, r, f.Intent, "provider unavailable", err)
		return
	}
	tok, err := oauth(cfg, p).Exchange(ctx, q.Get("code"), oauth2.VerifierOption(f.Verifier))
	if err != nil {
		l.fail(w, r, f.Intent, "code exchange failed", err)
		return
	}
	raw, _ := tok.Extra("id_token").(string)
	idt, err := p.Verifier(&gooidc.Config{ClientID: cfg.ClientID}).Verify(ctx, raw)
	if err != nil {
		l.fail(w, r, f.Intent, "ID token rejected", err)
		return
	}
	if subtle.ConstantTimeCompare([]byte(idt.Nonce), []byte(f.Nonce)) != 1 {
		l.fail(w, r, f.Intent, "nonce mismatch", nil)
		return
	}
	// Only from here on is anything written: the ID token is verified.
	if f.Intent == intentLogin {
		l.login(w, r, cfg, p, tok, f, idt)
		return
	}
	// Person data only fills an empty profile here, so a provider that
	// cannot tell it never fails a verified link or setup.
	per, err := l.fetchPerson(ctx, p, tok, idt)
	if err != nil {
		l.logger.Warn("oidc: person data unavailable", "intent", f.Intent, "err", err)
		per = person{source: "none"}
	}
	switch f.Intent {
	case intentLink:
		l.link(w, r, f, idt, per)
	case intentSetup:
		l.setup(w, r, f, idt, per)
	}
}

func (l *Login) login(w http.ResponseWriter, r *http.Request, cfg Config, p *gooidc.Provider, tok *oauth2.Token, f flow, idt *gooidc.IDToken) {
	ctx := r.Context()
	u, err := l.users.ByIdentity(ctx, f.Issuer, idt.Subject)
	if errors.Is(err, user.ErrNotFound) {
		var ok bool
		if u, ok = l.create(w, r, cfg, p, tok, f, idt); !ok {
			return
		}
	} else if err != nil {
		l.fail(w, r, f.Intent, "look up identity", err)
		return
	}
	if !l.signIn(w, r, f.Intent, u) {
		return
	}
	redirect(w, r, safeNext(f.Next))
}

// create opens the account for a first sign-in when the owner lets it, and
// reports false after answering the browser. Person data comes from userinfo
// and must hold a verified email unless the owner accepts unverified ones.
// An account is never matched by email: the address is profile data, not an
// identity.
func (l *Login) create(w http.ResponseWriter, r *http.Request, cfg Config, p *gooidc.Provider, tok *oauth2.Token, f flow, idt *gooidc.IDToken) (user.User, bool) {
	ctx := r.Context()
	refuse := func(reason string) (user.User, bool) {
		l.logger.Info("oidc: account not created", "issuer", f.Issuer, "reason", reason)
		redirect(w, r, "/login?oidc=unlinked")
		return user.User{}, false
	}
	if !cfg.CreateAccounts {
		return refuse("switch_off")
	}
	per, err := l.fetchPerson(l.ctx(r), p, tok, idt)
	if err == nil && per.unreadable {
		err = errors.New("userinfo: claims unreadable")
	}
	if err != nil {
		l.logger.Info("oidc: account not created", "issuer", f.Issuer, "reason", "userinfo_failed", "err", err)
		redirect(w, r, page(f.Intent)+"?oidc=failed")
		return user.User{}, false
	}
	per.Name = stripUnprintable(per.Name)
	// An address that does not parse is as good as none.
	if email, _ := user.ParseEmail(per.Email); email == "" && !cfg.AllowUnverifiedEmail {
		return refuse("email_missing")
	}
	if !bool(per.EmailVerified) && !cfg.AllowUnverifiedEmail {
		return refuse("email_unverified")
	}
	candidate, from := usernameCandidate(per)
	u, created, err := l.users.CreateFromIdentity(ctx, user.IdentityAccount{
		Issuer: f.Issuer, Subject: idt.Subject, Username: candidate, DisplayName: per.Name,
	})
	if err != nil {
		l.fail(w, r, f.Intent, "create account", err)
		return user.User{}, false
	}
	email := emailOutcome(per, false)
	if err := l.users.SetEmailIfEmpty(ctx, u.ID, per.Email, bool(per.EmailVerified)); err != nil {
		l.logger.Warn("oidc: create, store email failed", "user", u.ID, "err", err)
		email = "none"
	}
	if created {
		nameFrom := "username"
		if name := strings.TrimSpace(per.Name); name != "" && u.DisplayName == name {
			nameFrom = "name"
		}
		l.logger.Info("oidc: account created", "user", u.ID, "username", u.Username, "issuer", f.Issuer,
			"source", per.source, "username_from", from, "username_suffixed", u.Username != candidate,
			"display_name_from", nameFrom, "email", email, "email_verified", bool(per.EmailVerified))
	}
	return u, true
}

func (l *Login) link(w http.ResponseWriter, r *http.Request, f flow, idt *gooidc.IDToken, per person) {
	ctx := r.Context()
	// The account that started the flow must still be the one signed in.
	c, err := r.Cookie(auth.CookieName)
	if err != nil {
		l.fail(w, r, f.Intent, "no session at callback", nil)
		return
	}
	v, err := l.sessions.Authenticate(ctx, c.Value)
	if err != nil && !auth.CredentialRefused(err) {
		auth.InternalError(w, r, err)
		return
	}
	if err != nil || v.User.ID != f.UserID {
		l.fail(w, r, f.Intent, "session changed during the flow", nil)
		return
	}
	added, err := l.users.LinkIdentity(ctx, f.UserID, f.Issuer, idt.Subject)
	if errors.Is(err, user.ErrIdentityTaken) {
		l.logger.Info("oidc: link refused, identity taken", "user", f.UserID)
		redirect(w, r, "/settings?oidc=taken")
		return
	}
	if err != nil {
		l.fail(w, r, f.Intent, "link identity", err)
		return
	}
	// To the address confirmed before: one the provider fills in below is
	// not news to its holder. A stolen session that links its own identity
	// to stay in is what this notice is for; the identity it already had is
	// no news.
	if added {
		l.sessions.IdentityLinked(ctx, v.User, mail.IdentityProfile, "")
	}
	if err := l.users.SetEmailIfEmpty(ctx, f.UserID, per.Email, bool(per.EmailVerified)); err != nil {
		l.logger.Warn("oidc: link, store email failed", "user", f.UserID, "err", err)
	}
	l.logger.Info("oidc: identity linked", "user", f.UserID, "intent", f.Intent, "source", per.source, "email", emailOutcome(per, v.User.Email != ""))
	redirect(w, r, "/settings?oidc=linked")
}

// PeekSetupLinkByHash refuses a reset link, so this flow only ever finishes a
// setup link.
func (l *Login) setup(w http.ResponseWriter, r *http.Request, f flow, idt *gooidc.IDToken, per person) {
	ctx := r.Context()
	u, err := l.sessions.PeekSetupLinkByHash(ctx, f.Setup)
	if err != nil {
		l.fail(w, r, f.Intent, "setup link no longer open", err)
		return
	}
	added, err := l.users.LinkIdentity(ctx, u.ID, f.Issuer, idt.Subject)
	if errors.Is(err, user.ErrIdentityTaken) {
		l.logger.Info("oidc: setup refused, identity taken", "user", u.ID)
		redirect(w, r, "/welcome?oidc=taken")
		return
	}
	if err != nil {
		l.fail(w, r, f.Intent, "link identity", err)
		return
	}
	if _, err := l.sessions.ConsumeSetupLinkByHash(ctx, f.Setup, added); err != nil {
		l.fail(w, r, f.Intent, "setup link used meanwhile", err)
		return
	}
	if err := l.users.SetEmailIfEmpty(ctx, u.ID, per.Email, bool(per.EmailVerified)); err != nil {
		l.logger.Warn("oidc: setup, store email failed", "user", u.ID, "err", err)
	}
	l.logger.Info("oidc: identity linked", "user", u.ID, "intent", f.Intent, "source", per.source, "email", emailOutcome(per, u.Email != ""))
	if err := l.sessions.DeleteUserSessionsExcept(ctx, u.ID, ""); err != nil {
		l.fail(w, r, f.Intent, "end earlier sessions", err)
		return
	}
	if !l.signIn(w, r, f.Intent, u) {
		return
	}
	redirect(w, r, "/")
}

// cookie is the value of r's cookie name, empty when it has none.
func cookie(r *http.Request, name string) string {
	c, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return c.Value
}

// signIn opens a session for u and sets the cookies exactly as password
// login does, the device's accounts cookie included. It reports false after
// answering with a failure.
func (l *Login) signIn(w http.ResponseWriter, r *http.Request, intent string, u user.User) bool {
	ctx := r.Context()
	sess, err := l.sessions.StartSession(ctx, u)
	if err != nil {
		l.fail(w, r, intent, "start session", err)
		return false
	}
	entries := l.device.Parse(cookie(r, auth.AccountsCookieName))
	cookies, err := l.device.SignInCookies(ctx, l.sessions, cookie(r, auth.CookieName), entries, sess, l.secure)
	if err != nil {
		l.fail(w, r, intent, "hand over the device's accounts", err)
		return false
	}
	for _, c := range cookies {
		http.SetCookie(w, &c)
	}
	return true
}

// fail logs why a flow ended and sends the browser back to the page it
// started from. reason and err never carry a token, code or cookie value.
func (l *Login) fail(w http.ResponseWriter, r *http.Request, intent, reason string, err error) {
	l.logger.Info("oidc: flow failed", "intent", intent, "reason", reason, "err", err)
	redirect(w, r, page(intent)+"?oidc=failed")
}

func redirect(w http.ResponseWriter, r *http.Request, to string) {
	http.Redirect(w, r, to, http.StatusSeeOther)
}

func (l *Login) flowCookie(value string, maxAge int) http.Cookie {
	return http.Cookie{ //nolint:gosec // G124: Secure always on an https public URL, else the secureCookies flag (false only for local http dev); HttpOnly and SameSite are always set.
		Name:     flowCookie,
		Value:    value,
		Path:     flowPath,
		MaxAge:   maxAge,
		HttpOnly: true,
		// An https public URL means the browser reaches Rezepte over TLS,
		// whatever REZEPTE_SECURE_COOKIES says.
		Secure: l.secure || strings.HasPrefix(l.settings.env.PublicURL, "https://"),
		// Lax, not Strict: the callback is a top-level GET navigation coming
		// from the provider's site, which Lax lets the cookie ride along.
		SameSite: http.SameSiteLaxMode,
	}
}

// seal encodes f as payload.token: the JSON in base64url and its sign token,
// which carries the expiry.
func (l *Login) seal(f flow) string {
	raw, _ := json.Marshal(f)
	payload := base64.RawURLEncoding.EncodeToString(raw)
	token, _ := l.flowSign.Sign(payload, flowTTL)
	return payload + "." + token
}

// open verifies and decodes a sealed flow; a bad token or a passed expiry fail.
func (l *Login) open(value string) (flow, bool) {
	payload, token, ok := strings.Cut(value, ".")
	if !ok || !l.flowSign.Verify(payload, token) {
		return flow{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return flow{}, false
	}
	var f flow
	if err := json.Unmarshal(raw, &f); err != nil {
		return flow{}, false
	}
	return f, true
}

// safeNext keeps a post-login target only when it is a path on this origin,
// and never the login page itself. It mirrors safeNext in
// frontend/src/lib/api/auth.ts; the two must agree.
func safeNext(next string) string {
	if !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.HasPrefix(next, `/\`) {
		return "/"
	}
	u, err := url.Parse(next)
	if err != nil || u.Scheme != "" || u.Host != "" || strings.HasPrefix(u.Path, "/login") {
		return "/"
	}
	return u.RequestURI()
}
