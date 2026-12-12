package ai

import (
	"context"
	_ "embed"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/user"
)

//go:embed testdata/word.png
var wordPNG []byte

// testTimeout bounds a connection test; it is not the scan's idle deadline.
const testTimeout = 60 * time.Second

// TestResult is the outcome of a connection test; a failed test is a normal
// answer, not an HTTP error.
type TestResult struct {
	OK      bool   `json:"ok"`
	Reply   string `json:"reply,omitempty" doc:"What the model answered, when ok"`
	Reason  string `json:"reason,omitempty" enum:"refused,unreachable,timeout,no-image" doc:"Why the test failed"`
	Status  int    `json:"status,omitempty" doc:"The provider's HTTP status, for refused"`
	Message string `json:"message,omitempty" doc:"The provider's message for refused, the network's cause for unreachable"`
	Local   bool   `json:"local" doc:"True when the tested address is on the owner's own network"`
}

type aiTestInput struct {
	Kind string `path:"kind" enum:"text,image"`
	Body struct {
		BaseURL string  `json:"baseUrl" minLength:"1" maxLength:"2000"`
		Model   string  `json:"model" minLength:"1" maxLength:"200" doc:"The provider's model id; one ending in :online, the provider's web search, is refused (not_allowed)"`
		Key     *string `json:"key,omitempty" maxLength:"1000" doc:"Omitted uses the stored key, but only for the stored address"`
		KeyFrom string  `json:"keyFrom,omitempty" enum:"text,image" doc:"With key omitted, use this model's stored key instead, again only for its address"`
	}
}

type testOutput struct{ Body TestResult }

// RunTest asks the model for a joke (text) or to read a word from an image
// (image). The stored key, kind's or keyFrom's, goes only to its own address.
func RunTest(ctx context.Context, c *Client, svc *SettingsService, kind Kind, m Model, key *string, keyFrom Kind, locale string) (TestResult, error) {
	if err := checkModelID(m.ModelID); err != nil {
		return TestResult{}, err
	}
	base, err := NormalizeBaseURL(m.BaseURL)
	if err != nil {
		return TestResult{}, err
	}
	m.BaseURL = base
	resolveLocal(base)
	if key != nil {
		m.Key = *key
	} else {
		stored, ok, err := svc.storedKey(ctx, kind, keyFrom, base)
		if err != nil {
			return TestResult{}, err
		}
		if ok {
			m.Key = stored
		}
	}
	req := Request{User: []Part{{Text: text(locale, "ai_test_joke_prompt")}}, once: true}
	if kind == KindImage {
		req.User = []Part{{Text: text(locale, "ai_test_image_prompt")}, {Image: wordPNG, MIME: "image/png"}}
	}
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	reply, err := c.Stream(ctx, m, req, func(string) {})
	res := TestResult{OK: true, Reply: strings.TrimSpace(reply)}
	pe, provider := errors.AsType[*ProviderError](err)
	switch {
	case err == nil, errors.Is(err, ErrCut) && reply != "":
		if kind == KindImage && !strings.Contains(strings.ToLower(reply), "apfel") {
			res = TestResult{Reason: "no-image", Reply: res.Reply}
		}
	case provider:
		res = TestResult{Reason: "refused", Status: pe.Status, Message: pe.Message}
	case errors.Is(err, ErrTimeout), errors.Is(err, context.DeadlineExceeded):
		res = TestResult{Reason: "timeout"}
	default:
		// Unreachable, an empty or oversized answer: the address does not
		// speak the protocol.
		res = TestResult{Reason: "unreachable", Message: cause(err)}
	}
	res.Local = isLocal(base)
	logEnd("ai: model tested", err, "kind", kind, "ok", res.OK, "reason", res.Reason)
	return res, nil
}

// RegisterTest installs the owner's connection test.
func RegisterTest(api huma.API, svc *SettingsService, c *Client) {
	huma.Register(api, huma.Operation{
		OperationID: "test-ai-model", Method: http.MethodPost, Path: "/api/v1/settings/ai/{kind}/test",
		Summary: "Test an AI model", Tags: []string{"settings"},
		Description: "Sends a short request to the model and reports whether it answered; a failed test is a 200 with ok false.",
		Security:    auth.SessionSecurity, Errors: []int{401, 403, 422},
	}, func(ctx context.Context, in *aiTestInput) (*testOutput, error) {
		u, err := auth.RequireRole(ctx, user.RoleSuperadmin)
		if err != nil {
			return nil, err
		}
		res, err := RunTest(ctx, c, svc, Kind(in.Kind), Model{BaseURL: in.Body.BaseURL, ModelID: in.Body.Model}, in.Body.Key, Kind(in.Body.KeyFrom), string(u.Locale))
		if err != nil {
			return nil, refusedSetting(err)
		}
		return &testOutput{Body: res}, nil
	})
}
