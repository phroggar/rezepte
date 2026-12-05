package oidc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	gooidc "github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/s-frei/rezepte/service/internal/user"
)

// person is what Rezepte reads about whoever signed in, besides iss and sub.
type person struct {
	Subject           string   `json:"sub"`
	Email             string   `json:"email"`
	EmailVerified     verified `json:"email_verified"`
	Name              string   `json:"name"`
	PreferredUsername string   `json:"preferred_username"`
	source            string   // "userinfo" | "id_token"
	unreadable        bool     // a claim was mistyped: only the sub was read
}

// verified reads email_verified leniently: JSON true or the string "true" in
// any case (some providers send a string) mean verified; anything else -
// false, "false", a number, an object - means unverified, never an error.
type verified bool

func (v *verified) UnmarshalJSON(b []byte) error {
	var x any
	_ = json.Unmarshal(b, &x)
	switch x := x.(type) {
	case bool:
		*v = verified(x)
	case string:
		*v = verified(strings.EqualFold(x, "true"))
	default:
		*v = false
	}
	return nil
}

// maxUserinfo caps what Rezepte reads of a userinfo answer.
const maxUserinfo = 1 << 20

// fetchPerson reads person data from the userinfo endpoint when discovery
// names one, else from the ID token. The identity itself only ever comes
// from the verified ID token; userinfo about another subject is refused.
// Person data that does not decode is no error: it comes back empty.
func (l *Login) fetchPerson(ctx context.Context, p *gooidc.Provider, tok *oauth2.Token, idt *gooidc.IDToken) (person, error) {
	endpoint := p.UserInfoEndpoint()
	if endpoint == "" {
		var per person
		if err := idt.Claims(&per); err != nil {
			per = person{}
		}
		per.source = "id_token"
		return per, nil
	}
	// ponytail: no signed (application/jwt) userinfo; switch to p.UserInfo's key set if a provider needs it
	// p.UserInfo is not used: it decodes email_verified strictly (a provider
	// sending "TRUE" would fail) and puts the response body into its error.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return person{}, fmt.Errorf("userinfo: %w", err)
	}
	tok.SetAuthHeader(req)
	resp, err := l.client.Do(req)
	if err != nil {
		return person{}, fmt.Errorf("userinfo: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		// The status code only: the reason phrase is the provider's text.
		return person{}, fmt.Errorf("userinfo: %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxUserinfo))
	if err != nil {
		return person{}, fmt.Errorf("userinfo: read: %w", err)
	}
	var per person
	if err := json.Unmarshal(body, &per); err != nil {
		// A mistyped claim empties the person data; only the sub must read.
		var s struct {
			Sub string `json:"sub"`
		}
		if json.Unmarshal(body, &s) != nil {
			return person{}, errors.New("userinfo: no readable sub")
		}
		per = person{Subject: s.Sub, unreadable: true}
	}
	if per.Subject == "" || per.Subject != idt.Subject {
		return person{}, errors.New("userinfo: sub does not match the ID token")
	}
	per.source = "userinfo"
	return per, nil
}

// emailOutcome names what became of per.Email for the log:
// "none" | "unusable" | "kept" | "stored".
func emailOutcome(per person, hadEmail bool) string {
	if per.Email == "" {
		return "none"
	}
	if e, err := user.ParseEmail(per.Email); err != nil || e == "" {
		return "unusable"
	}
	if hadEmail {
		return "kept"
	}
	return "stored"
}
