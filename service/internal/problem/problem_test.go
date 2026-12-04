package problem

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/humatest"
)

// thing carries every schema keyword the API's request schemas use.
type thing struct {
	Title string   `json:"title" minLength:"2" maxLength:"5"`
	Name  string   `json:"name,omitempty" pattern:"\\S"`
	Link  string   `json:"link,omitempty" pattern:"^https?://"`
	Path  string   `json:"path,omitempty" pattern:"^/recipes/"`
	Other string   `json:"other,omitempty" pattern:"^x"`
	Count int      `json:"count,omitempty" minimum:"1" maximum:"9"`
	Ratio float64  `json:"ratio,omitempty" exclusiveMinimum:"0"`
	Big   float64  `json:"big,omitempty" maximum:"1000000"`
	Tags  []string `json:"tags,omitempty" minItems:"1" maxItems:"2" uniqueItems:"true"`
	Kind  string   `json:"kind,omitempty" enum:"a,b"`
	Mail  string   `json:"mail,omitempty" format:"email"`
	URL   string   `json:"url,omitempty" format:"uri"`
	Day   string   `json:"day,omitempty" format:"date"`
	At    string   `json:"at,omitempty" format:"date-time"`
	Flag  bool     `json:"flag,omitempty"`
	Sub   *struct {
		Name string `json:"name"`
	} `json:"sub,omitempty"`
}

// TestHumaValidationIsCoded runs huma's own validation once per message it
// can refuse with here, so a huma that words, builds or sends one
// differently fails this test rather than a form.
func TestHumaValidationIsCoded(t *testing.T) {
	_, api := humatest.New(t)
	huma.Post(api, "/things", func(context.Context, *struct{ Body thing }) (*struct{}, error) {
		return nil, nil
	})
	cases := []struct {
		body     string
		location string
		code     Code
		limit    *float64
	}{
		{`{}`, "body.title", Required, nil},
		{`{"title":"ok","sub":{}}`, "body.sub.name", Required, nil},
		{`{"title":"ok","nope":1}`, "body.nope", UnknownField, nil},
		{`{"title":"x"}`, "body.title", TooShort, new(float64(2))},
		{`{"title":"toolong"}`, "body.title", TooLong, new(float64(5))},
		{`{"title":"ok","count":0}`, "body.count", BelowMin, new(float64(1))},
		{`{"title":"ok","count":10}`, "body.count", AboveMax, new(float64(9))},
		{`{"title":"ok","big":2000000}`, "body.big", AboveMax, new(float64(1_000_000))},
		{`{"title":"ok","ratio":-1}`, "body.ratio", NotAboveMin, new(float64(0))},
		{`{"title":"ok","tags":[]}`, "body.tags", TooFew, new(float64(1))},
		{`{"title":"ok","tags":["a","b","c"]}`, "body.tags", TooMany, new(float64(2))},
		{`{"title":"ok","tags":["a","a"]}`, "body.tags", NotUnique, nil},
		{`{"title":"ok","kind":"c"}`, "body.kind", NotOneOf, nil},
		{`{"title":"ok","name":"  "}`, "body.name", Blank, nil},
		{`{"title":"ok","link":"ftp://x"}`, "body.link", NotURL, nil},
		{`{"title":"ok","path":"/x"}`, "body.path", Invalid, nil},
		{`{"title":"ok","other":"y"}`, "body.other", Invalid, nil},
		{`{"title":"ok","mail":"nope"}`, "body.mail", NotEmail, nil},
		{`{"title":"ok","mail":"A <a@example.org>"}`, "body.mail", NotEmail, nil},
		{`{"title":"ok","url":"example.org"}`, "body.url", NotURL, nil},
		{`{"title":"ok","url":":x"}`, "body.url", NotURL, nil},
		{`{"title":"ok","day":"tomorrow"}`, "body.day", NotDate, nil},
		{`{"title":"ok","at":"tomorrow"}`, "body.at", NotDate, nil},
		{`{"title":"ok","ratio":"x"}`, "body.ratio", NotNumber, nil},
		{`{"title":"ok","count":1.5}`, "body.count", NotNumber, nil},
		{`{"title":7}`, "body.title", WrongType, nil},
		{`{"title":"ok","flag":"x"}`, "body.flag", WrongType, nil},
		{`{"title":"ok","tags":"x"}`, "body.tags", WrongType, nil},
		{`{"title":"ok","sub":"x"}`, "body.sub", WrongType, nil},
	}
	hit := map[*rule]bool{}
	for _, c := range cases {
		rec := api.Post("/things", strings.NewReader(c.body))
		var got ErrorModel
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if rec.Code != http.StatusUnprocessableEntity || len(got.Errors) != 1 {
			t.Errorf("%s: status %d, body %s", c.body, rec.Code, rec.Body)
			continue
		}
		d := got.Errors[0]
		if d.Location != c.location || d.Code != c.code || d.Message == "" ||
			(d.Limit == nil) != (c.limit == nil) || (d.Limit != nil && *d.Limit != *c.limit) {
			t.Errorf("%s: got %s, want %s %s %v", c.body, rec.Body, c.location, c.code, c.limit)
		}
		r, _ := ruleFor(d.Message)
		hit[r] = true
	}
	for i := range rules {
		if !hit[&rules[i]] {
			t.Errorf("no case makes huma send the message of %s (%q)", rules[i].keyword, *rules[i].format)
		}
	}
}

func TestOwnAndForeignErrors(t *testing.T) {
	err := huma.Error409Conflict("username already taken", At("body.username", Taken, "taken"), context.Canceled)
	got, ok := err.(*ErrorModel)
	if !ok || got.Status != 409 || len(got.Errors) != 2 {
		t.Fatalf("got %#v", err)
	}
	if got.Errors[0].Code != Taken || got.Errors[0].Location != "body.username" || got.Errors[1].Code != Invalid {
		t.Errorf("got %+v, %+v", got.Errors[0], got.Errors[1])
	}
	if d := Limited("body.days", AboveMax, 30, "x"); *d.Limit != 30 {
		t.Errorf("limit = %v", *d.Limit)
	}
}

// TestEvery4xxIsCoded: a status that says it all gives its code to an error
// with no detail, and a 422, which says nothing, must be named by its
// handler - under go test it panics, so every handler test that reaches one
// fails.
func TestEvery4xxIsCoded(t *testing.T) {
	for status, want := range map[int]Code{
		400: Invalid, 401: Unauthenticated, 403: Forbidden, 404: NotFound, 409: Conflict,
		410: Gone, 413: RequestTooLarge, 415: UnsupportedType, 429: RateLimited,
	} {
		got := Model(status, "x")
		if len(got.Errors) != 1 || got.Errors[0].Code != want || got.Errors[0].Location != "" {
			t.Errorf("%d: %+v, want %s", status, got.Errors, want)
		}
	}
	if got := Model(500, "x"); len(got.Errors) != 0 {
		t.Errorf("500: %+v", got.Errors)
	}
	if got := Model(404, "x", At("path.id", NotFound, "x")); len(got.Errors) != 1 || got.Errors[0].Location != "path.id" {
		t.Errorf("a detail given is kept alone: %+v", got.Errors)
	}
	if got := Refuse(NothingToChange, "x").(*ErrorModel); got.Status != 422 || got.Errors[0].Code != NothingToChange {
		t.Errorf("Refuse: %+v", got)
	}
	defer func() {
		if recover() == nil {
			t.Error("a 422 without a coded detail did not panic under test")
		}
	}()
	_ = Model(422, "x")
}
