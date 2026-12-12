package ai_test

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/config"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/httpserver"
	"github.com/s-frei/rezepte/service/internal/settings"
	"github.com/s-frei/rezepte/service/internal/user"
)

const aiPath = "/api/v1/settings/ai"

type apiEnv struct {
	h                 http.Handler
	owner, admin, mem *http.Cookie
	token             string
	client            *ai.Client
}

func newAPI(t *testing.T) *apiEnv {
	t.Helper()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	cookies := map[user.Role]*http.Cookie{}
	sessions := auth.NewService(conn, users)
	var ownerID string
	for name, role := range map[string]user.Role{"olga": user.RoleSuperadmin, "adam": user.RoleAdmin, "mia": user.RoleUser} {
		u, err := users.Create(ctx, user.CreateParams{Username: name, Password: "pw", Role: role})
		if err != nil {
			t.Fatal(err)
		}
		sess, err := sessions.StartSession(ctx, u)
		if err != nil {
			t.Fatal(err)
		}
		cookies[role] = &http.Cookie{Name: auth.CookieName, Value: sess.Token}
		if role == user.RoleSuperadmin {
			ownerID = u.ID
		}
	}
	tokens := auth.NewTokenService(conn, users)
	raw, _, err := tokens.Create(ctx, ownerID, "reader", []string{auth.ScopeRecipesRead}, nil)
	if err != nil {
		t.Fatal(err)
	}
	cfg, _ := config.LoadFrom(map[string]string{})
	srv := httpserver.New(cfg, slog.New(slog.DiscardHandler), fstest.MapFS{}, httpserver.Options{
		APIMiddleware:   auth.Middleware(sessions, tokens, false),
		SecuritySchemes: auth.SecuritySchemes(),
	})
	svc := ai.NewSettings(sqlc.New(conn))
	client := ai.NewClient()
	ai.RegisterSettings(srv.API(), svc, client)
	ai.RegisterTest(srv.API(), svc, client)
	ai.RegisterInstructions(srv.API())
	settings.Register(srv.API(), settings.NewService(conn), func(context.Context) bool { return false },
		func() settings.PDFInfo { return settings.PDFInfo{} },
		func(ctx context.Context) ai.AIAvailability {
			s, _ := svc.Get(ctx)
			return s.Available()
		})
	return &apiEnv{h: srv.Handler(), owner: cookies[user.RoleSuperadmin], admin: cookies[user.RoleAdmin], mem: cookies[user.RoleUser], token: raw, client: client}
}

func (e *apiEnv) do(method, path, body string, c *http.Cookie, bearer string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Host = "localhost:8060"
	req.Header.Set("Origin", "http://localhost:8060")
	if c != nil {
		req.AddCookie(c)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	return got
}

const textBody = `{"name":"Qwen lokal","baseUrl":"http://ollama:11434/v1/","model":"qwen3","key":"s3cr3t-key"}`

func TestOwnerReadsWithoutKey(t *testing.T) {
	e := newAPI(t)
	if rec := e.do("PUT", aiPath+"/text", textBody, e.owner, ""); rec.Code != 200 || strings.Contains(rec.Body.String(), "s3cr3t-key") {
		t.Fatalf("put: %d %s", rec.Code, rec.Body.String())
	}
	rec := e.do("GET", aiPath, "", e.owner, "")
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "s3cr3t-key") {
		t.Fatalf("get: %d %s", rec.Code, rec.Body.String())
	}
	got := decode(t, rec)
	text, _ := got["text"].(map[string]any)
	want := map[string]any{"name": "Qwen lokal", "displayName": "Qwen lokal", "set": true, "baseUrl": "http://ollama:11434/v1", "model": "qwen3", "keySet": true}
	for k, v := range want {
		if text[k] != v {
			t.Errorf("text.%s = %v, want %v", k, text[k], v)
		}
	}
	image, _ := got["image"].(map[string]any)
	if image["keySet"] != false || image["baseUrl"] != "" || image["set"] != false || image["displayName"] != "" {
		t.Errorf("image = %v", image)
	}
	if got["textFrom"] != "text" {
		t.Errorf("textFrom = %v", got["textFrom"])
	}
}

// Text mode goes to the text model, else the image model, else nowhere;
// a model without a name is shown by its ID.
func TestOwnerSeesWhereTextGoes(t *testing.T) {
	e := newAPI(t)
	if got := decode(t, e.do("GET", aiPath, "", e.owner, "")); got["textFrom"] != "none" {
		t.Fatalf("no model: %v", got["textFrom"])
	}
	e.do("PUT", aiPath+"/image", `{"baseUrl":"http://ollama:11434/v1","model":"llava"}`, e.owner, "")
	got := decode(t, e.do("GET", aiPath, "", e.owner, ""))
	if got["textFrom"] != "image" || got["image"].(map[string]any)["displayName"] != "llava" {
		t.Fatalf("image alone: %v", got)
	}
}

func TestOwnerOnly(t *testing.T) {
	e := newAPI(t)
	const body = `{"baseUrl":"http://ollama:11434/v1","model":"m"}` // both the save's and the test's
	for _, op := range []struct{ method, path string }{
		{"GET", aiPath}, {"PUT", aiPath + "/text"}, {"DELETE", aiPath + "/text"}, {"POST", aiPath + "/text/test"},
	} {
		for _, c := range []*http.Cookie{e.admin, e.mem} {
			if rec := e.do(op.method, op.path, body, c, ""); rec.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d", op.method, op.path, c.Value[:4], rec.Code)
			}
		}
		if rec := e.do(op.method, op.path, body, nil, e.token); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s token: %d", op.method, op.path, rec.Code)
		}
		if rec := e.do(op.method, op.path, body, nil, ""); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s anonymous: %d", op.method, op.path, rec.Code)
		}
	}
}

func TestSaveAndTestRefusals(t *testing.T) {
	e := newAPI(t)
	for name, tc := range map[string]struct{ method, path, body, location string }{
		"bad base URL":          {"PUT", "/text", `{"baseUrl":"ollama:11434","model":"m"}`, "body.baseUrl"},
		"unknown kind":          {"PUT", "/nope", textBody, "path.kind"},
		"six scans":             {"PUT", "/text", `{"baseUrl":"http://box/v1","model":"m","scans":6}`, "body.scans"},
		"negative scans":        {"PUT", "/text", `{"baseUrl":"http://box/v1","model":"m","scans":-1}`, "body.scans"},
		"test of a bad address": {"POST", "/text/test", `{"baseUrl":"ftp://x","model":"m"}`, "body.baseUrl"},
		// The provider's web search would fetch what a page names.
		"web search":         {"PUT", "/text", `{"baseUrl":"http://box/v1","model":"openai/gpt-4o:online"}`, `"code":"not_allowed","message":"pick a model without the provider's web search","location":"body.model"`},
		"test of web search": {"POST", "/image/test", `{"baseUrl":"http://box/v1","model":"m:Online"}`, `"code":"not_allowed","message":"pick a model without the provider's web search","location":"body.model"`},
	} {
		rec := e.do(tc.method, aiPath+tc.path, tc.body, e.owner, "")
		if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), tc.location) {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body.String())
		}
	}
}

func TestDeleteResetsKind(t *testing.T) {
	e := newAPI(t)
	e.do("PUT", aiPath+"/text", textBody, e.owner, "")
	e.do("PUT", aiPath+"/image", textBody, e.owner, "")
	if rec := e.do("DELETE", aiPath+"/text", "", e.owner, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("%d", rec.Code)
	}
	got := decode(t, e.do("GET", aiPath, "", e.owner, ""))
	text, image := got["text"].(map[string]any), got["image"].(map[string]any)
	if text["baseUrl"] != "" || text["keySet"] != false || text["name"] != "" || image["name"] != "Qwen lokal" {
		t.Fatalf("%v", got)
	}
}

func TestGetSettingsShowsAvailability(t *testing.T) {
	e := newAPI(t)
	e.do("PUT", aiPath+"/text", textBody, e.owner, "")
	rec := e.do("GET", "/api/v1/settings", "", e.mem, "")
	if strings.Contains(rec.Body.String(), "s3cr3t-key") || strings.Contains(rec.Body.String(), "ollama:11434") {
		t.Fatalf("leak: %s", rec.Body.String())
	}
	got := decode(t, rec)["ai"].(map[string]any)
	if got["text"].(map[string]any)["name"] != "Qwen lokal" || got["image"] != nil {
		t.Fatalf("%v", got)
	}
}

func TestPutKeepsKeyOnlyForItsAddress(t *testing.T) {
	e := newAPI(t)
	e.do("PUT", aiPath+"/text", `{"name":"C","baseUrl":"https://cloud.example/v1","model":"m","key":"k1"}`, e.owner, "")

	// Another address without a key: refused, nothing saved.
	rec := e.do("PUT", aiPath+"/text", `{"name":"X","baseUrl":"https://evil.example/v1","model":"m"}`, e.owner, "")
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "body.key") {
		t.Fatalf("other address: %d %s", rec.Code, rec.Body.String())
	}
	text := decode(t, e.do("GET", aiPath, "", e.owner, ""))["text"].(map[string]any)
	if text["baseUrl"] != "https://cloud.example/v1" || text["name"] != "C" || text["keySet"] != true {
		t.Fatalf("saved anyway: %v", text)
	}

	// The same address, written differently: the key stays.
	rec = e.do("PUT", aiPath+"/text", `{"name":"C2","baseUrl":"https://cloud.example/v1/","model":"m"}`, e.owner, "")
	if text := decode(t, rec)["text"].(map[string]any); rec.Code != 200 || text["keySet"] != true || text["name"] != "C2" {
		t.Fatalf("same address: %d %s", rec.Code, rec.Body.String())
	}

	// Another address with a new key, or with the key removed: saved.
	rec = e.do("PUT", aiPath+"/text", `{"baseUrl":"https://other.example/v1","model":"m","key":"k2"}`, e.owner, "")
	if text := decode(t, rec)["text"].(map[string]any); rec.Code != 200 || text["baseUrl"] != "https://other.example/v1" || text["keySet"] != true {
		t.Fatalf("new key: %d %s", rec.Code, rec.Body.String())
	}
	rec = e.do("PUT", aiPath+"/text", `{"baseUrl":"http://ollama:11434/v1","model":"m","key":""}`, e.owner, "")
	if text := decode(t, rec)["text"].(map[string]any); rec.Code != 200 || text["baseUrl"] != "http://ollama:11434/v1" || text["keySet"] != false {
		t.Fatalf("key removed: %d %s", rec.Code, rec.Body.String())
	}
}

func TestOwnerSeesWhetherLocal(t *testing.T) {
	e := newAPI(t)
	e.do("PUT", aiPath+"/text", textBody, e.owner, "")
	e.do("PUT", aiPath+"/image", `{"baseUrl":"https://api.openai.com/v1","model":"m","key":"k"}`, e.owner, "")
	got := decode(t, e.do("GET", aiPath, "", e.owner, ""))
	if got["text"].(map[string]any)["local"] != true || got["image"].(map[string]any)["local"] != false {
		t.Fatalf("%v", got)
	}
	e.do("DELETE", aiPath+"/text", "", e.owner, "")
	if got := decode(t, e.do("GET", aiPath, "", e.owner, "")); got["text"].(map[string]any)["local"] != false {
		t.Fatalf("unset model reads as local: %v", got)
	}
}

// The chat instruction needs no model, only a member.
func TestMemberReadsTheChatInstruction(t *testing.T) {
	e := newAPI(t)
	rec := e.do("GET", "/api/v1/ai/instructions/list", "", e.mem, "")
	if got, _ := decode(t, rec)["text"].(string); rec.Code != 200 || !strings.HasPrefix(got, "You write shopping lists") {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do("GET", "/api/v1/ai/instructions/list", "", nil, ""); rec.Code != 401 {
		t.Errorf("without a session: %d", rec.Code)
	}
	if rec := e.do("GET", "/api/v1/ai/instructions/menu", "", e.mem, ""); rec.Code != 422 {
		t.Errorf("unknown format: %d", rec.Code)
	}
}

// The owner reads which optional fields a model's provider refused since
// the start, so the card can say a refine goes without its schema.
func TestOwnerReadsRefusedFields(t *testing.T) {
	e := newAPI(t)
	e.do("PUT", aiPath+"/text", textBody, e.owner, "")
	e.client.Omit(ai.Model{BaseURL: "http://ollama:11434/v1", ModelID: "qwen3"}, "response_format")
	got := decode(t, e.do("GET", aiPath, "", e.owner, ""))
	text, _ := got["text"].(map[string]any)
	image, _ := got["image"].(map[string]any)
	if r, _ := text["refused"].([]any); len(r) != 1 || r[0] != "response_format" {
		t.Errorf("text.refused = %v, want response_format", text["refused"])
	}
	if r, ok := image["refused"].([]any); !ok || len(r) != 0 {
		t.Errorf("image.refused = %v, want []", image["refused"])
	}
}

// A save or a removal forgets every refusal: the owner may have fixed the
// provider or picked another model, and the next request proves it anew.
func TestSavingForgetsRefusedFields(t *testing.T) {
	e := newAPI(t)
	m := ai.Model{BaseURL: "http://ollama:11434/v1", ModelID: "qwen3"}
	for _, change := range []func(){
		func() { e.do("PUT", aiPath+"/text", textBody, e.owner, "") },
		func() { e.do("DELETE", aiPath+"/image", "", e.owner, "") },
	} {
		e.do("PUT", aiPath+"/text", textBody, e.owner, "")
		e.client.Omit(m, "response_format")
		change()
		if r := e.client.Refused(m); len(r) != 0 {
			t.Errorf("refused %v after a change, want none", r)
		}
	}
}

// The owner reads each model's last failure with the provider's status,
// and a save or a removal forgets it, as it does a refusal.
func TestOwnerReadsLastFailure(t *testing.T) {
	e := newAPI(t)
	m := ai.Model{BaseURL: "http://ollama:11434/v1", ModelID: "qwen3"}
	for _, change := range []func(){
		func() { e.do("PUT", aiPath+"/text", textBody, e.owner, "") },
		func() { e.do("DELETE", aiPath+"/image", "", e.owner, "") },
	} {
		e.do("PUT", aiPath+"/text", textBody, e.owner, "")
		e.client.NoteFailure(m, "refused", &ai.ProviderError{Status: 400, Message: "no"})
		got := decode(t, e.do("GET", aiPath, "", e.owner, ""))
		text, _ := got["text"].(map[string]any)
		image, _ := got["image"].(map[string]any)
		f, _ := text["lastFailure"].(map[string]any)
		if f["reason"] != "refused" || f["status"] != 400.0 || f["at"] == nil {
			t.Errorf("text.lastFailure = %v, want refused (400) with a time", text["lastFailure"])
		}
		if v, ok := image["lastFailure"]; !ok || v != nil {
			t.Errorf("image.lastFailure = %v, want null", v)
		}
		change()
		got = decode(t, e.do("GET", aiPath, "", e.owner, ""))
		if text, _ := got["text"].(map[string]any); text["lastFailure"] != nil {
			t.Errorf("lastFailure %v after a change, want null", text["lastFailure"])
		}
	}
}
