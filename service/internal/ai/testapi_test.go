package ai_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

type seen struct {
	mu   sync.Mutex
	auth []string
}

func (s *seen) last() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.auth[len(s.auth)-1]
}

// fakeModel answers every request with reply (or status when not 200) and
// records the Authorization header.
func fakeModel(t *testing.T, reply string, status int) (*httptest.Server, *seen) {
	t.Helper()
	s := &seen{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.auth = append(s.auth, r.Header.Get("Authorization"))
		s.mu.Unlock()
		if status != 200 {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"message":"bad key"}}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": reply}}}})
		_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", b)
	}))
	t.Cleanup(srv.Close)
	return srv, s
}

func testBody(url, key string) string {
	if key == "" {
		return `{"baseUrl":"` + url + `","model":"m"}`
	}
	return `{"baseUrl":"` + url + `","model":"m","key":"` + key + `"}`
}

func TestConnectionTest(t *testing.T) {
	joke, _ := fakeModel(t, "Why did the egg blush?", 200)
	apfel, _ := fakeModel(t, "  APFEL\n", 200)
	blind, _ := fakeModel(t, "I can't see images", 200)
	denied, _ := fakeModel(t, "", 401)
	e := newAPI(t)
	cases := []struct {
		name, kind, url string
		want            map[string]any
	}{
		{"joke", "text", joke.URL, map[string]any{"ok": true, "reply": "Why did the egg blush?"}},
		{"image reads the word", "image", apfel.URL, map[string]any{"ok": true, "reply": "APFEL"}},
		{"image cannot see", "image", blind.URL, map[string]any{"ok": false, "reason": "no-image"}},
		{"refused", "text", denied.URL, map[string]any{"ok": false, "reason": "refused", "status": float64(401), "message": "bad key"}},
		{"unreachable", "text", "http://127.0.0.1:1", map[string]any{"ok": false, "reason": "unreachable"}},
	}
	for _, c := range cases {
		rec := e.do("POST", aiPath+"/"+c.kind+"/test", testBody(c.url, ""), e.owner, "")
		if rec.Code != 200 {
			t.Fatalf("%s: %d %s", c.name, rec.Code, rec.Body.String())
		}
		got := decode(t, rec)
		for k, v := range c.want {
			if got[k] != v {
				t.Errorf("%s: %s = %v, want %v", c.name, k, got[k], v)
			}
		}
	}
}

func TestConnectionTestSendsStoredKeyOnlyToStoredURL(t *testing.T) {
	srv, got := fakeModel(t, "ha", 200)
	other, otherGot := fakeModel(t, "ha", 200)
	e := newAPI(t)
	put := `{"baseUrl":"` + srv.URL + `","model":"m","key":"stored-key"}`
	if rec := e.do("PUT", aiPath+"/text", put, e.owner, ""); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	e.do("POST", aiPath+"/text/test", testBody(srv.URL, ""), e.owner, "")
	if got.last() != "Bearer stored-key" {
		t.Errorf("same URL: Authorization = %q", got.last())
	}
	e.do("POST", aiPath+"/text/test", testBody(srv.URL+"/", ""), e.owner, "")
	if got.last() != "Bearer stored-key" {
		t.Errorf("trailing slash: Authorization = %q", got.last())
	}
	e.do("POST", aiPath+"/text/test", testBody(other.URL, ""), e.owner, "")
	if otherGot.last() != "" {
		t.Errorf("new URL: Authorization = %q, want none", otherGot.last())
	}
	e.do("POST", aiPath+"/text/test", testBody(other.URL, "typed"), e.owner, "")
	if otherGot.last() != "Bearer typed" {
		t.Errorf("typed key: Authorization = %q", otherGot.last())
	}
}

func TestConnectionTestOwnerOnly(t *testing.T) {
	e := newAPI(t)
	for _, c := range []*http.Cookie{e.admin, e.mem} {
		if rec := e.do("POST", aiPath+"/text/test", testBody("http://x/v1", ""), c, ""); rec.Code != http.StatusForbidden {
			t.Errorf("%d", rec.Code)
		}
	}
	if rec := e.do("POST", aiPath+"/text/test", testBody("ftp://x", ""), e.owner, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("bad url: %d", rec.Code)
	}
}
