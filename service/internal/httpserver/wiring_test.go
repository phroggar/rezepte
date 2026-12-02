package httpserver_test

import (
	"bytes"
	"context"
	"encoding/json"
	stdimage "image"
	"image/png"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/avatar"
	"github.com/s-frei/rezepte/service/internal/config"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/httpserver"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/mcpserver"
	"github.com/s-frei/rezepte/service/internal/mealplan"
	"github.com/s-frei/rezepte/service/internal/pdf"
	"github.com/s-frei/rezepte/service/internal/preview"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/push"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/settings"
	"github.com/s-frei/rezepte/service/internal/share"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/tokenapi"
	"github.com/s-frei/rezepte/service/internal/transfer"
	"github.com/s-frei/rezepte/service/internal/user"
	"github.com/s-frei/rezepte/service/internal/userapi"
)

// fullApp is the whole API wired the way main.go does it, plus the services
// a test needs to hand itself a session.
//
// It lives in package httpserver_test (not httpserver) because the feature
// packages import httpserver in their own tests; an external test package
// keeps that from becoming an import cycle.
type fullApp struct {
	srv      *httpserver.Server
	users    *user.Service
	sessions *auth.Service
	tokens   *auth.TokenService
	recipes  *recipe.Service
	links    *image.UploadLinks
}

// wiringPublicURL is the address fullApp's upload links are built on.
const wiringPublicURL = "https://rezepte.example"

func newFullApp(t *testing.T) fullApp {
	t.Helper()
	cfg, err := config.LoadFrom(map[string]string{})
	if err != nil {
		t.Fatal(err)
	}
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	sessions := auth.NewService(conn, users)
	tokens := auth.NewTokenService(conn, users)
	dataDir := t.TempDir()
	imageDir := filepath.Join(dataDir, "images")
	images := image.NewService(conn, imageDir)
	instance := settings.NewService(conn)
	previews, err := preview.NewService(t.Context(), conn, instance, images, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	shares := share.NewService(conn, instance, users)

	srv := httpserver.New(cfg, slog.New(slog.DiscardHandler), fstest.MapFS{"index.html": {Data: []byte("app")}}, httpserver.Options{
		APIMiddleware:   auth.Middleware(sessions, tokens, cfg.SecureCookies),
		SecuritySchemes: auth.SecuritySchemes(),
		SpecGuard:       auth.RequireAuthOrLogin(sessions, tokens, cfg.SecureCookies),
		LinkPreview:     httpserver.PreviewFuncs(shares.ForRequest, previews.ForRequest),
		ShellHeaders:    share.ShellHeaders,
	})
	auth.Register(srv.API(), sessions, auth.NewDevice(make([]byte, 32)), cfg.SecureCookies)
	recipes := recipe.NewService(conn, imageDir)
	recipe.Register(srv.API(), recipes)
	shoppingSvc := shopping.NewService(conn)
	shopping.Register(srv.API(), shoppingSvc)
	planSvc := mealplan.NewService(conn, shoppingSvc)
	mealplan.Register(srv.API(), planSvc)
	mealplan.RegisterFeed(srv.API(), mealplan.NewFeeds(conn, ""))
	links := image.NewUploadLinks(wiringPublicURL, users)
	if err := mcpserver.Register(srv.API(), recipes, shoppingSvc, planSvc, "test", mcpserver.Photos{Images: images, Links: links, Fetch: recipeimport.NewFetcher("test", recipeimport.PublicOnly)}); err != nil {
		t.Fatal(err)
	}
	image.Register(srv.API(), images)
	image.RegisterUploadLink(srv.API(), images, links)
	transfer.Register(srv.API(), transfer.NewService(recipes, images, dataDir, transfer.InputValidator(srv.API())))
	pdf.Register(srv.API(), pdf.NewService(pdf.NewRenderer(dataDir, 1), recipes, images, instance, "", "test", true, slog.New(slog.DiscardHandler)))
	settings.Register(srv.API(), instance, func(context.Context) bool { return false }, func() settings.PDFInfo { return settings.PDFInfo{} }, func(context.Context) ai.AIAvailability { return ai.AIAvailability{} })
	preview.Register(srv.API(), previews)
	share.Register(srv.API(), shares)
	avatars := avatar.NewService(conn, t.TempDir(), images)
	share.RegisterPublic(srv.API(), shares, recipes, images, avatars)
	push.Register(srv.API(), push.NewService(conn, "", nil))
	userapi.Register(srv.API(), users, sessions, avatars, nil, nil, userapi.NewCounts(recipes, shoppingSvc, planSvc))
	tokenapi.Register(srv.API(), tokens)
	return fullApp{srv: srv, users: users, sessions: sessions, tokens: tokens, recipes: recipes, links: links}
}

// issueToken creates an admin and returns the raw value of an API token of
// theirs holding scopes.
func (a fullApp) issueToken(t *testing.T, scopes ...string) string {
	t.Helper()
	ctx := t.Context()
	u, err := a.users.Create(ctx, user.CreateParams{Username: "agent", Password: "secret123", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	raw, _, err := a.tokens.Create(ctx, u.ID, "t", scopes, nil)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// login creates a plain user and returns the cookie a browser would hold
// after signing in. Role user, not admin: reading the contract is not an
// administrative act, and the test would pass either way if it were.
func (a fullApp) login(t *testing.T) *http.Cookie {
	t.Helper()
	ctx := t.Context()
	if _, err := a.users.Create(ctx, user.CreateParams{Username: "reader", Password: "secret123", Role: user.RoleUser}); err != nil {
		t.Fatal(err)
	}
	s, err := a.sessions.Login(ctx, "reader", "secret123")
	if err != nil {
		t.Fatal(err)
	}
	return &http.Cookie{Name: auth.CookieName, Value: s.Token}
}

func (a fullApp) get(path string, cookie *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	a.srv.Handler().ServeHTTP(rec, req)
	return rec
}

// specRoutes is every route huma registers for the contract itself: the
// OpenAPI document in all four flavors it emits (3.1 plus the 3.0
// downgrades, each as JSON and YAML), the schema registry and the Scalar
// docs page. None of them is a huma operation, so auth.Middleware never
// sees them - httpserver.Options.SpecGuard is what covers them.
var specRoutes = []string{
	"/api/v1/docs",
	"/api/v1/openapi.json",
	"/api/v1/openapi.yaml",
	"/api/v1/openapi-3.0.json",
	"/api/v1/openapi-3.0.yaml",
	"/api/v1/schemas/Card.json",
}

// TestSpecRoutesNeedASession pins that an instance reachable from the
// internet hands a stranger nothing to read. The document describes the
// deployed version's surface, which is more than the released spec the user
// docs publish - see docs/memory/content/features/users-and-auth.mdx.
func TestSpecRoutesNeedASession(t *testing.T) {
	app := newFullApp(t)
	for _, route := range specRoutes {
		if got := app.get(route, nil).Code; got != http.StatusUnauthorized {
			t.Errorf("GET %s without a cookie: status %d, want %d", route, got, http.StatusUnauthorized)
		}
	}
}

// TestSpecRoutesServeASession is the other half: the guard must not lock out
// the people who are supposed to read the contract.
func TestSpecRoutesServeASession(t *testing.T) {
	app := newFullApp(t)
	cookie := app.login(t)
	for _, route := range specRoutes {
		if got := app.get(route, cookie).Code; got != http.StatusOK {
			t.Errorf("GET %s with a session: status %d, want %d", route, got, http.StatusOK)
		}
	}
}

// TestBrowserIsSentToTheLoginForm is the assembled version of what
// auth.RequireAuthOrLogin promises: on the whole server, a person opening
// the docs page lands on the login form, while the document a script fetches
// from the very same guard still refuses with a 401.
func TestBrowserIsSentToTheLoginForm(t *testing.T) {
	app := newFullApp(t)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/docs", nil)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	rec := httptest.NewRecorder()
	app.srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusSeeOther {
		t.Errorf("browser on /api/v1/docs: status %d, want %d", rec.Code, http.StatusSeeOther)
	}
	if loc := rec.Header().Get("Location"); loc != "/login?next=%2Fapi%2Fv1%2Fdocs" {
		t.Errorf("Location = %q", loc)
	}

	if got := app.get("/api/v1/openapi.json", nil).Code; got != http.StatusUnauthorized {
		t.Errorf("script on /api/v1/openapi.json: status %d, want %d", got, http.StatusUnauthorized)
	}
}

// TestPublicRoutesStayPublic guards the other direction: the path matching
// behind the guard is a prefix test, so it is the kind of thing that
// silently swallows more than it should.
func TestPublicRoutesStayPublic(t *testing.T) {
	app := newFullApp(t)
	for _, route := range []string{"/healthz", "/recipes/x"} {
		if got := app.get(route, nil).Code; got != http.StatusOK {
			t.Errorf("GET %s without a cookie: status %d, want %d", route, got, http.StatusOK)
		}
	}
}

// TestWellKnownIsNotTheSPA pins that nothing under /.well-known/ falls
// through to index.html: an MCP client that gets a 401 from /mcp looks there
// for OAuth metadata, and a 200 with the app shell would read as a broken
// document instead of "this server has none".
func TestWellKnownIsNotTheSPA(t *testing.T) {
	app := newFullApp(t)
	for _, route := range []string{
		"/.well-known/oauth-protected-resource",
		"/.well-known/oauth-protected-resource/mcp",
		"/.well-known/oauth-authorization-server",
		"/.well-known/openid-configuration",
	} {
		rec := app.get(route, nil)
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET %s: status %d, want 404", route, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/problem+json") {
			t.Errorf("GET %s: Content-Type = %q, want problem+json", route, ct)
		}
	}
}

// TestEveryFeatureRegisters renders the OpenAPI document. huma panics when
// two feature packages give different Go types the same schema name (e.g.
// two types called List), and it does so while generating the schema - so
// without this test such a clash only surfaces when the binary serves
// /api/v1/openapi.json, which no per-package handler test reaches because
// each registers a single feature.
func TestEveryFeatureRegisters(t *testing.T) {
	app := newFullApp(t)
	rec := app.get("/api/v1/openapi.json", app.login(t))
	if rec.Code != http.StatusOK {
		t.Fatalf("openapi.json: status %d, body %s", rec.Code, rec.Body.String())
	}

	var doc struct {
		Paths map[string]map[string]struct {
			OperationID string `json:"operationId"`
		} `json:"paths"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatalf("openapi.json is not JSON: %v", err)
	}
	ids := make(map[string]bool)
	for _, methods := range doc.Paths {
		for _, op := range methods {
			ids[op.OperationID] = true
		}
	}
	// One operation per feature package: proof that all eleven registrations
	// made it into the same document.
	for _, id := range []string{"login", "list-recipes", "upload-image", "import-recipes", "get-settings", "create-share-link", "list-users", "list-api-tokens", "create-public-share", "get-public-recipe", "create-pdf", "preview-pdf"} {
		if !ids[id] {
			t.Errorf("operation %q missing from the OpenAPI document", id)
		}
	}
}

// TestEveryTagIsDeclared holds the tag names in the operations and the tag
// declarations of the document to each other. An operation's Tags field does
// not create a declaration, so a new endpoint under a new name emits a
// document that groups operations under a tag it never defines - which the
// Scalar page renders as a bare slug and the generated reference in
// docs/user/ skips entirely, since it builds one page per declared tag.
// A declaration nothing uses is the same fault the other way round: it
// generates an empty documentation page.
func TestEveryTagIsDeclared(t *testing.T) {
	app := newFullApp(t)
	rec := app.get("/api/v1/openapi.json", app.login(t))
	if rec.Code != http.StatusOK {
		t.Fatalf("openapi.json: status %d, body %s", rec.Code, rec.Body.String())
	}

	var doc struct {
		Tags  []struct{ Name string } `json:"tags"`
		Paths map[string]map[string]struct {
			Tags []string `json:"tags"`
		} `json:"paths"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatalf("openapi.json is not JSON: %v", err)
	}

	declared := make(map[string]bool, len(doc.Tags))
	for _, tag := range doc.Tags {
		declared[tag.Name] = true
	}
	used := make(map[string]bool)
	for path, methods := range doc.Paths {
		for method, op := range methods {
			for _, name := range op.Tags {
				used[name] = true
				if !declared[name] {
					t.Errorf("%s %s uses tag %q, which the document does not declare", method, path, name)
				}
			}
		}
	}
	for _, tag := range doc.Tags {
		if !used[tag.Name] {
			t.Errorf("tag %q is declared but no operation uses it", tag.Name)
		}
	}
}

// TestEveryRefusalHasACode walks every request schema of the document: each
// keyword huma can refuse a request by must have a code in problem, whose
// own test then runs huma's validation for it. A new keyword, format or
// pattern in a struct tag fails here until problem names it.
func TestEveryRefusalHasACode(t *testing.T) {
	app := newFullApp(t)
	rec := app.get("/api/v1/openapi.json", app.login(t))
	var doc struct {
		Paths map[string]map[string]struct {
			RequestBody struct {
				Content map[string]struct{ Schema map[string]any }
			}
			Parameters []struct{ Schema map[string]any }
		}
		Components struct{ Schemas map[string]map[string]any }
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatalf("openapi.json is not JSON: %v", err)
	}
	// What huma never refuses a value by; readOnly and writeOnly refuse
	// nothing in a request either.
	unchecked := map[string]bool{"type:null": true, "format:int32": true, "format:int64": true, "format:float": true, "format:double": true, "format:binary": true}
	valued := []string{"minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "enum", "const", "minProperties", "maxProperties", "dependentRequired", "oneOf", "anyOf", "allOf", "not", "patternDescription"}
	seen := map[string]bool{}
	need := func(where, keyword string) {
		if !unchecked[keyword] && !problem.Covers(keyword) {
			t.Errorf("%s: %s has no code in problem", where, keyword)
		}
	}
	var walk func(where string, s map[string]any)
	walk = func(where string, s map[string]any) {
		if ref, ok := s["$ref"].(string); ok {
			name := ref[strings.LastIndex(ref, "/")+1:]
			if !seen[name] {
				seen[name] = true
				walk(name, doc.Components.Schemas[name])
			}
			return
		}
		for _, k := range valued {
			if _, ok := s[k]; ok {
				need(where, k)
			}
		}
		if req, _ := s["required"].([]any); len(req) > 0 {
			need(where, "required")
		}
		if s["additionalProperties"] == false {
			need(where, "additionalProperties")
		}
		// A multipart file part is "binary", which huma does not check.
		if s["contentEncoding"] == "base64" {
			need(where, "contentEncoding")
		}
		if s["uniqueItems"] == true {
			need(where, "uniqueItems")
		}
		types, _ := s["type"].([]any)
		if one, ok := s["type"].(string); ok {
			types = []any{one}
		}
		for _, typ := range types {
			need(where, "type:"+typ.(string))
		}
		if f, ok := s["format"].(string); ok {
			need(where, "format:"+f)
		}
		if p, ok := s["pattern"].(string); ok {
			need(where, "pattern")
			if !problem.CoversPattern(p) {
				t.Errorf("%s: pattern %q has no code in problem", where, p)
			}
		}
		props, _ := s["properties"].(map[string]any)
		for name, p := range props {
			walk(where+"."+name, p.(map[string]any))
		}
		for _, k := range []string{"items", "additionalProperties"} {
			if sub, ok := s[k].(map[string]any); ok {
				walk(where+"."+k, sub)
			}
		}
	}
	for path, methods := range doc.Paths {
		for method, op := range methods {
			for _, c := range op.RequestBody.Content {
				walk(method+" "+path, c.Schema)
			}
			for _, p := range op.Parameters {
				walk(method+" "+path, p.Schema)
			}
		}
	}
	if len(seen) == 0 {
		t.Fatal("no request schema was walked")
	}
}

func TestMCPRefusesSessionCookie(t *testing.T) {
	a := newFullApp(t)
	cookie := a.login(t)
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(cookie)
	rec := httptest.NewRecorder()
	a.srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}

func TestMCPGetIsNotTheSPA(t *testing.T) {
	a := newFullApp(t)
	rec := a.get("/mcp", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401 (not the SPA shell)", rec.Code)
	}
}

func TestMCPGetWithTokenIs405(t *testing.T) {
	a := newFullApp(t)
	raw := a.issueToken(t, auth.ScopeRecipesRead)
	req := httptest.NewRequest(http.MethodGet, "/mcp", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	a.srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", rec.Code)
	}
}

func TestMCPTokenWithoutRecipesReadIs403(t *testing.T) {
	a := newFullApp(t)
	raw := a.issueToken(t, auth.ScopeUsersRead)
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	a.srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
}

// TestMCPChecksOrigin pins the transport rule that a server MUST validate
// Origin: a token does not make a foreign page's request acceptable, while a
// same-origin or Origin-less client (every desktop MCP client) goes through.
func TestMCPChecksOrigin(t *testing.T) {
	a := newFullApp(t)
	raw := a.issueToken(t, auth.ScopeRecipesRead)
	cases := []struct {
		name   string
		origin string
		want   int
	}{
		{"foreign origin", "https://evil.example", http.StatusForbidden},
		{"same origin", "http://example.com", http.StatusOK},
		{"no origin", "", http.StatusOK},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(
				`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}`))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "application/json, text/event-stream")
			req.Header.Set("Authorization", "Bearer "+raw)
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			rec := httptest.NewRecorder()
			a.srv.Handler().ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d: %s", rec.Code, tc.want, rec.Body.String())
			}
			if tc.want == http.StatusForbidden && !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/problem+json") {
				t.Fatalf("Content-Type = %q, want problem+json", rec.Header().Get("Content-Type"))
			}
		})
	}
}

// bearer adds an Authorization header to every request the MCP client sends.
type bearer struct{ raw string }

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.raw)
	return http.DefaultTransport.RoundTrip(r)
}

// TestMCPSpeaksTheProtocol runs the SDK's own client against the whole
// server: initialize, tools/list and one write, through the same middleware
// chain and huma registry main.go builds, so a schema that only breaks under
// the production API config shows here.
func TestMCPSpeaksTheProtocol(t *testing.T) {
	a := newFullApp(t)
	raw := a.issueToken(t, auth.ScopeRecipesRead, auth.ScopeRecipesWrite, auth.ScopeRecipesDelete)
	ts := httptest.NewServer(a.srv.Handler())
	t.Cleanup(ts.Close)

	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	cs, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint:   ts.URL + "/mcp",
		HTTPClient: &http.Client{Transport: bearer{raw: raw}},
		MaxRetries: -1,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	if name := cs.InitializeResult().ServerInfo.Name; name != "rezepte" {
		t.Fatalf("server name = %q", name)
	}

	tools, err := cs.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(tools.Tools) != 15 {
		t.Fatalf("%d tools, want 15", len(tools.Tools))
	}

	res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "create_recipe", Arguments: map[string]any{"recipe": map[string]any{
		"title": "Soup", "description": "", "servings": 2,
		"prepMinutes": nil, "cookMinutes": nil, "sourceUrl": nil, "tags": []any{},
		"ingredientGroups": []any{map[string]any{"name": nil, "ingredients": []any{
			map[string]any{"quantity": 1, "unit": nil, "name": "Leek", "note": nil},
		}}},
		"steps": []any{map[string]any{"text": "Cook the leek.", "references": []any{}, "times": []any{}, "photos": []any{}}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError {
		t.Fatalf("create_recipe: %v", res.Content)
	}
}

// TestShareLinksNeedASession pins the one boundary link previews rest on: a
// token is minted only for someone who may read recipes. A stranger who could
// mint one would get any recipe's title, description and cover out of the
// unauthenticated preview routes.
func TestShareLinksNeedASession(t *testing.T) {
	app := newFullApp(t)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/recipes/01a0dcd1-18a9-77b8-95a5-467da6963beb/share-link", nil)
	rec := httptest.NewRecorder()
	app.srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("POST share-link without a session: status %d, want 401", rec.Code)
	}
}

// TestLinkPreviewCoverIsNotTheSPA pins that the cover route answers for
// itself without a session: a 404 for a cover it will not show, never the app
// shell with a 200 and never a login redirect.
func TestLinkPreviewCoverIsNotTheSPA(t *testing.T) {
	app := newFullApp(t)
	rec := app.get("/link-preview/01a0dcd1-18a9-77b8-95a5-467da6963beb/01a0dcd1-18ab-7eb1-8ca2-4d435a0d5157?share=x.y", nil)
	if rec.Code != http.StatusNotFound {
		t.Errorf("GET a cover without a valid token: status %d, want 404", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "app") {
		t.Errorf("the cover route fell through to the SPA: %q", rec.Body.String())
	}
}

// TestPublicSharesWiring pins the boundary of public shares on the whole
// server: managing them needs a session, while the public recipe and its
// photos answer a stranger for themselves - a 404 for a link that serves
// nothing, never the app shell and never a login redirect.
func TestPublicSharesWiring(t *testing.T) {
	app := newFullApp(t)
	if got := app.get("/api/v1/shares", nil).Code; got != http.StatusUnauthorized {
		t.Errorf("GET /api/v1/shares without a session: status %d, want 401", got)
	}
	for _, route := range []string{"/api/v1/public/shares/x", "/public-images/x/y/thumb.jpg", "/public-images/x/sharer.jpg"} {
		for _, accept := range []string{"", "text/html,application/xhtml+xml"} {
			req := httptest.NewRequest(http.MethodGet, route, nil)
			if accept != "" {
				req.Header.Set("Accept", accept)
			}
			rec := httptest.NewRecorder()
			app.srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusNotFound {
				t.Errorf("GET %s (Accept %q) without a session: status %d, want 404", route, accept, rec.Code)
			}
			if strings.Contains(rec.Body.String(), "app") {
				t.Errorf("GET %s fell through to the SPA: %q", route, rec.Body.String())
			}
		}
	}

	rec := app.get("/api/v1/users", app.loginAdmin(t))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"canSharePublicly":true`) {
		t.Errorf("users payload: status %d, body %s", rec.Code, rec.Body.String())
	}
}

// loginAdmin creates an admin and returns their session cookie.
func (a fullApp) loginAdmin(t *testing.T) *http.Cookie {
	t.Helper()
	ctx := t.Context()
	if _, err := a.users.Create(ctx, user.CreateParams{Username: "keeper", Password: "secret123", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	s, err := a.sessions.Login(ctx, "keeper", "secret123")
	if err != nil {
		t.Fatal(err)
	}
	return &http.Cookie{Name: auth.CookieName, Value: s.Token}
}

// TestUploadLinkReachableWithoutSession pins the upload link route through
// the whole middleware stack: it declares no Security, and a client such as
// curl holds neither a session nor an Origin, only the signed link. A
// default that started demanding authentication would break every link
// photo_upload_link hands out, and only this test would see it.
func TestUploadLinkReachableWithoutSession(t *testing.T) {
	a := newFullApp(t)
	ctx := t.Context()
	u, err := a.users.Create(ctx, user.CreateParams{Username: "cook", Password: "secret123", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	r, err := a.recipes.Create(ctx, u.ID, recipe.Input{
		Title: "Leek soup", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Leek"}}}},
		Steps:            []recipe.Step{{Text: "Cook the leek."}},
	})
	if err != nil {
		t.Fatal(err)
	}
	link, _, err := a.links.Issue(r.ID, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	var photo bytes.Buffer
	if err := png.Encode(&photo, stdimage.NewNRGBA(stdimage.Rect(0, 0, 96, 72))); err != nil {
		t.Fatal(err)
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", "dish.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(photo.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, strings.TrimPrefix(link, wiringPublicURL), &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	a.srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
}
