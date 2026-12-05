package oidc_test

import (
	"bytes"
	"context"
	"maps"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/oidc"
	"github.com/s-frei/rezepte/service/internal/user"
)

func createAccounts(c *oidc.Config) { c.CreateAccounts = true }

func allowUnverified(c *oidc.Config) { c.AllowUnverifiedEmail = true }

// lena is someone the provider knows and Rezepte does not.
var lena = idClaims{
	Subject: "sub-lena", Email: "lena@example.com", EmailVerified: true,
	Name: "Lena Huber", PreferredUsername: "lena",
}

// created returns lena's account, failing when there is none.
func (e *env) created(t *testing.T) user.User {
	t.Helper()
	u, err := e.users.ByIdentity(context.Background(), e.idp.URL, lena.Subject)
	if err != nil {
		t.Fatalf("no account for lena: %v", err)
	}
	return u
}

func wantNoAccount(t *testing.T, e *env, logs *bytes.Buffer) {
	t.Helper()
	for _, secret := range []string{"lena@example.com", "sub-lena"} {
		if strings.Contains(logs.String(), secret) {
			t.Errorf("logs carry %q:\n%s", secret, logs)
		}
	}
	if got := e.owner(t, lena.Subject); got != "" {
		t.Fatalf("account %q created", got)
	}
}

func countLogs(buf *bytes.Buffer, msg string) int {
	return strings.Count(buf.String(), `"msg":"`+msg+`"`)
}

func TestCreateOnFirstSignIn(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t, createAccounts)
	rec := e.run(t, "login", url.Values{"next": {"/recipes/x"}}, nil, lena)
	wantRedirect(t, rec, "/recipes/x")
	if got := e.me(t, cookieNamed(rec, auth.CookieName)); got != "lena" {
		t.Fatalf("signed in as %q, want lena", got)
	}
	u := e.created(t)
	if u.Role != user.RoleUser || u.HasPassword || u.Username != "lena" || u.DisplayName != "Lena Huber" {
		t.Fatalf("account %+v", u)
	}
	if u.Email != "lena@example.com" || !u.EmailVerified {
		t.Fatalf("email %q verified=%v", u.Email, u.EmailVerified)
	}
	line := wantLog(t, logs, "oidc: account created", map[string]any{
		"level": "INFO", "user": u.ID, "username": "lena", "issuer": e.idp.URL, "source": "userinfo",
		"username_from": "preferred_username", "username_suffixed": false, "display_name_from": "name",
		"email": "stored", "email_verified": true,
	})
	keys := slices.Sorted(maps.Keys(line))
	want := []string{"display_name_from", "email", "email_verified", "issuer", "level", "msg", "source", "time", "user", "username", "username_from", "username_suffixed"}
	if !slices.Equal(keys, want) {
		t.Errorf("log keys %v, want %v", keys, want)
	}
	for _, secret := range []string{"lena@example.com", "sub-lena"} {
		if strings.Contains(logs.String(), secret) {
			t.Errorf("logs carry %q:\n%s", secret, logs)
		}
	}
}

func TestCreateOffStaysUnlinked(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	wantRedirect(t, e.run(t, "login", nil, nil, lena), "/login?oidc=unlinked")
	wantNoAccount(t, e, logs)
	wantLog(t, logs, "oidc: account not created", map[string]any{"reason": "switch_off", "issuer": e.idp.URL})
	if e.idp.userinfoHits != 0 {
		t.Fatalf("userinfo asked %d times", e.idp.userinfoHits)
	}
}

func TestCreateRefusesUnverified(t *testing.T) {
	unverified := lena
	unverified.EmailVerified = false

	logs := captureLogs(t)
	e := newEnv(t, createAccounts)
	wantRedirect(t, e.run(t, "login", nil, nil, unverified), "/login?oidc=unlinked")
	wantNoAccount(t, e, logs)
	wantLog(t, logs, "oidc: account not created", map[string]any{"reason": "email_unverified"})

	logs = captureLogs(t)
	e = newEnv(t, createAccounts, allowUnverified)
	wantRedirect(t, e.run(t, "login", nil, nil, unverified), "/")
	u := e.created(t)
	if u.Email != "lena@example.com" || u.EmailVerified {
		t.Fatalf("email %q verified=%v", u.Email, u.EmailVerified)
	}
	wantLog(t, logs, "oidc: account created", map[string]any{"email": "stored", "email_verified": false})
}

func TestCreateRefusesMissingEmail(t *testing.T) {
	for _, email := range []string{"", "not an address"} {
		noEmail := lena
		noEmail.Email = email

		logs := captureLogs(t)
		e := newEnv(t, createAccounts)
		wantRedirect(t, e.run(t, "login", nil, nil, noEmail), "/login?oidc=unlinked")
		wantNoAccount(t, e, logs)
		wantLog(t, logs, "oidc: account not created", map[string]any{"reason": "email_missing"})

		logs = captureLogs(t)
		e = newEnv(t, createAccounts, allowUnverified)
		wantRedirect(t, e.run(t, "login", nil, nil, noEmail), "/")
		if u := e.created(t); u.Email != "" {
			t.Fatalf("email %q stored", u.Email)
		}
		outcome := map[string]string{"": "none", "not an address": "unusable"}[email]
		wantLog(t, logs, "oidc: account created", map[string]any{"email": outcome})
	}
}

func TestCreateUserinfoDown(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t, createAccounts)
	e.idp.userinfoDown = true
	wantFailed(t, e.run(t, "login", nil, nil, lena))
	wantNoAccount(t, e, logs)
	if _, err := e.users.ByUsername(context.Background(), "lena"); err == nil {
		t.Fatal("a user row was created")
	}
	line := wantLog(t, logs, "oidc: account not created", map[string]any{"reason": "userinfo_failed"})
	if s, _ := line["err"].(string); !strings.Contains(s, "500") {
		t.Fatalf("err %q", s)
	}
	if strings.Contains(logs.String(), userinfoSecret) {
		t.Fatalf("logs carry the response body:\n%s", logs)
	}
}

// TestCreateRefusesUnusableUserinfo: userinfo about another subject, or with a
// mistyped claim, creates nothing even with unverified addresses allowed.
func TestCreateRefusesUnusableUserinfo(t *testing.T) {
	for name, tc := range map[string]struct {
		setup func(e *env)
		err   string
	}{
		"foreign sub":   {func(e *env) { e.idp.userinfoSub = "other" }, "sub does not match"},
		"mistyped name": {func(e *env) { e.idp.tamper = func(c map[string]any) map[string]any { c["name"] = 123; return c } }, "unreadable"},
	} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t)
			e := newEnv(t, createAccounts, allowUnverified)
			tc.setup(e)
			wantFailed(t, e.run(t, "login", nil, nil, lena))
			wantNoAccount(t, e, logs)
			line := wantLog(t, logs, "oidc: account not created", map[string]any{"reason": "userinfo_failed"})
			if s, _ := line["err"].(string); !strings.Contains(s, tc.err) {
				t.Fatalf("err %q, want %q", s, tc.err)
			}
			if n := countLogs(logs, "oidc: flow failed"); n != 0 {
				t.Fatalf("%d flow failed lines", n)
			}
		})
	}
}

// TestCreateStripsUnprintableName: format characters go, spaces stay.
func TestCreateStripsUnprintableName(t *testing.T) {
	e := newEnv(t, createAccounts)
	c := lena
	c.Name = "Lena\u200b \u202eHuber"
	wantRedirect(t, e.run(t, "login", nil, nil, c), "/")
	if u := e.created(t); u.DisplayName != "Lena Huber" {
		t.Fatalf("display name %q", u.DisplayName)
	}
}

// TestCreateNeverMatchesByEmail: an address is profile data, never an
// identity: anna holding the same verified address gains no sign-in.
func TestCreateNeverMatchesByEmail(t *testing.T) {
	ctx := context.Background()
	logs := captureLogs(t)
	e := newEnv(t, createAccounts)
	if err := e.users.SetEmailIfEmpty(ctx, e.anna.ID, lena.Email, true); err != nil {
		t.Fatal(err)
	}
	c := lena
	c.PreferredUsername = "anna"
	wantRedirect(t, e.run(t, "login", nil, nil, c), "/")
	u := e.created(t)
	if u.ID == e.anna.ID || u.Username != "anna-2" {
		t.Fatalf("signed in as %+v", u)
	}
	if _, err := e.users.IdentityLinkedAt(ctx, e.anna.ID, e.idp.URL); err == nil {
		t.Fatal("anna got an identity")
	}
	wantLog(t, logs, "oidc: account created", map[string]any{"username": "anna-2", "username_suffixed": true})
}

func TestSecondSignInReusesAccount(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t, createAccounts)
	wantRedirect(t, e.run(t, "login", nil, nil, lena), "/")
	first := e.created(t)
	hits := e.idp.userinfoHits
	rec := e.run(t, "login", nil, nil, lena)
	wantRedirect(t, rec, "/")
	if got := e.me(t, cookieNamed(rec, auth.CookieName)); got != first.Username {
		t.Fatalf("signed in as %q, want %q", got, first.Username)
	}
	if n := countLogs(logs, "oidc: account created"); n != 1 {
		t.Fatalf("%d accounts created", n)
	}
	if e.idp.userinfoHits != hits {
		t.Fatal("a linked sign-in asked userinfo")
	}
}
