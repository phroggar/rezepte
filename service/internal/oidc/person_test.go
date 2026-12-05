package oidc_test

import (
	"context"
	"net/url"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/oidc"
)

// TestPersonFromUserinfo: an ID token without the email; userinfo has it,
// and the link takes it from there.
func TestPersonFromUserinfo(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	e.idp.bareIDToken = true
	rec := e.run(t, "link", nil, e.passwordLogin(t), idClaims{Subject: "sub-sam", Email: "sam@example.com", EmailVerified: true})
	wantRedirect(t, rec, "/settings?oidc=linked")
	sam, _ := e.users.ByID(context.Background(), e.sam.ID)
	if sam.Email != "sam@example.com" || !sam.EmailVerified {
		t.Fatalf("email %q verified=%v", sam.Email, sam.EmailVerified)
	}
	wantLog(t, logs, "oidc: identity linked", map[string]any{
		"user": e.sam.ID, "intent": "link", "source": "userinfo", "email": "stored",
	})
	for _, secret := range []string{"sam@example.com", "sub-sam"} {
		if strings.Contains(logs.String(), secret) {
			t.Errorf("logs carry %q:\n%s", secret, logs)
		}
	}
}

// TestPersonFromUserinfoOnSetup: setup logs the same line, and an address
// the account already has is kept.
func TestPersonFromUserinfoOnSetup(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	link, err := e.sessions.IssueSetupLink(context.Background(), e.sam, e.anna.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.users.SetEmailIfEmpty(context.Background(), e.anna.ID, "anna@home.example", true); err != nil {
		t.Fatal(err)
	}
	rec := e.run(t, "setup", url.Values{"setup": {link.Token}}, nil, idClaims{Subject: "sub-anna", Email: "anna@example.com"})
	wantRedirect(t, rec, "/")
	wantLog(t, logs, "oidc: identity linked", map[string]any{
		"user": e.anna.ID, "intent": "setup", "source": "userinfo", "email": "kept",
	})
}

func TestPersonFallsBackToIDToken(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	e.idp.noUserinfo = true
	rec := e.run(t, "link", nil, e.passwordLogin(t), idClaims{Subject: "sub-sam", Email: "sam@example.com", EmailVerified: true})
	wantRedirect(t, rec, "/settings?oidc=linked")
	sam, _ := e.users.ByID(context.Background(), e.sam.ID)
	if sam.Email != "sam@example.com" || !sam.EmailVerified {
		t.Fatalf("email %q verified=%v", sam.Email, sam.EmailVerified)
	}
	wantLog(t, logs, "oidc: identity linked", map[string]any{"source": "id_token", "email": "stored"})
	if e.idp.userinfoHits != 0 {
		t.Fatalf("userinfo asked %d times", e.idp.userinfoHits)
	}
}

// TestPersonRejectsForeignSubject: userinfo about someone else is not
// believed (OIDC Core 5.3.2), but the verified link still happens.
func TestPersonRejectsForeignSubject(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	e.idp.userinfoSub = "other"
	rec := e.run(t, "link", nil, e.passwordLogin(t), idClaims{Subject: "sub-sam", Email: "sam@example.com", EmailVerified: true})
	wantRedirect(t, rec, "/settings?oidc=linked")
	if got := e.owner(t, "sub-sam"); got != "sam" {
		t.Fatalf("identity belongs to %q, want sam", got)
	}
	sam, _ := e.users.ByID(context.Background(), e.sam.ID)
	if sam.Email != "" {
		t.Fatalf("stored %q from a foreign subject's userinfo", sam.Email)
	}
	rec2 := wantLog(t, logs, "oidc: person data unavailable", map[string]any{"level": "WARN", "intent": "link"})
	wantLog(t, logs, "oidc: identity linked", map[string]any{"source": "none", "email": "none"})
	if s, _ := rec2["err"].(string); s == "" || strings.Contains(s, "other") {
		t.Fatalf("err %q", s)
	}
}

func TestPersonUserinfoErrorHidesBody(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	e.idp.userinfoDown = true
	rec := e.run(t, "link", nil, e.passwordLogin(t), idClaims{Subject: "sub-sam", Email: "sam@example.com"})
	wantRedirect(t, rec, "/settings?oidc=linked")
	line := wantLog(t, logs, "oidc: person data unavailable", map[string]any{"intent": "link"})
	if s, _ := line["err"].(string); s != "userinfo: 500" {
		t.Fatalf("err %q, want the status code only", s)
	}
	if strings.Contains(logs.String(), userinfoSecret) {
		t.Fatalf("logs carry the response body:\n%s", logs)
	}
}

func TestScopeProfileOnlyWithCreateAccounts(t *testing.T) {
	for _, tc := range []struct {
		create bool
		want   string
	}{{false, "openid email"}, {true, "openid email profile"}} {
		e := newEnv(t, func(c *oidc.Config) { c.CreateAccounts = tc.create })
		authorize, _ := flow(t, e.h, "login", nil, nil)
		if got := mustParse(t, authorize).Query().Get("scope"); got != tc.want {
			t.Errorf("create accounts %v: scope %q, want %q", tc.create, got, tc.want)
		}
	}
}

// TestPersonMistypedClaim: a claim of the wrong type empties the person
// data, but the matching sub still lets the verified link happen.
func TestPersonMistypedClaim(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	e.idp.tamper = func(c map[string]any) map[string]any {
		c["name"] = 123
		return c
	}
	rec := e.run(t, "link", nil, e.passwordLogin(t), idClaims{Subject: "sub-sam", Email: "sam@example.com", EmailVerified: true})
	wantRedirect(t, rec, "/settings?oidc=linked")
	wantLog(t, logs, "oidc: identity linked", map[string]any{"source": "userinfo", "email": "none"})
}
