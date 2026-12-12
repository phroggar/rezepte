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
	busy, busySeen := fakeModel(t, "", 503)
	e := newAPI(t)
	cases := []struct {
		name, kind, url string
		want            map[string]any
	}{
		{"joke", "text", joke.URL, map[string]any{"ok": true, "reply": "Why did the egg blush?"}},
		{"image reads the word", "image", apfel.URL, map[string]any{"ok": true, "reply": "APFEL"}},
		{"image cannot see", "image", blind.URL, map[string]any{"ok": false, "reason": "no-image"}},
		{"refused", "text", denied.URL, map[string]any{"ok": false, "reason": "refused", "status": float64(401), "message": "bad key"}},
		// The owner sees "not now" at once: the test never retries.
		{"busy", "text", busy.URL, map[string]any{"ok": false, "reason": "refused", "status": float64(503)}},
		// The cause is short: the network's words, not the URL.
		{"unreachable", "text", "http://127.0.0.1:1", map[string]any{"ok": false, "reason": "unreachable", "message": "dial tcp 127.0.0.1:1: connect: connection refused"}},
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
	if n := len(busySeen.auth); n != 1 {
		t.Errorf("busy: %d requests, want 1", n)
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

// One connection for both models: keyFrom takes the other model's stored
// key, which never reaches the browser and goes only to its own address.
func TestKeyFromTakesTheOtherModelsKey(t *testing.T) {
	srv, got := fakeModel(t, "Apfel", 200)
	other, otherGot := fakeModel(t, "Apfel", 200)
	e := newAPI(t)
	e.do("PUT", aiPath+"/text", `{"baseUrl":"`+srv.URL+`","model":"m","key":"text-key"}`, e.owner, "")
	from := func(url string) string { return `{"baseUrl":"` + url + `","model":"m","keyFrom":"text"}` }

	e.do("POST", aiPath+"/image/test", from(srv.URL), e.owner, "")
	if got.last() != "Bearer text-key" {
		t.Errorf("unsaved test: Authorization = %q", got.last())
	}
	e.do("POST", aiPath+"/image/test", from(other.URL), e.owner, "")
	if otherGot.last() != "" {
		t.Errorf("other address: Authorization = %q, want none", otherGot.last())
	}
	if rec := e.do("PUT", aiPath+"/image", from(other.URL), e.owner, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("save to another address: %d, want 422", rec.Code)
	}
	rec := e.do("PUT", aiPath+"/image", from(srv.URL), e.owner, "")
	if img := decode(t, rec)["image"].(map[string]any); rec.Code != 200 || img["keySet"] != true {
		t.Fatalf("save: %d %s", rec.Code, rec.Body.String())
	}
	// Stored as the image model's own: its test sends it without keyFrom.
	e.do("POST", aiPath+"/image/test", testBody(srv.URL, ""), e.owner, "")
	if got.last() != "Bearer text-key" {
		t.Errorf("saved copy: Authorization = %q", got.last())
	}
}

// The text card without a text model tests the image model as text mode
// uses it: the joke, sent with the image model's stored key.
func TestTextTestThroughTheImageModel(t *testing.T) {
	srv, got := fakeModel(t, "Why did the egg blush?", 200)
	e := newAPI(t)
	e.do("PUT", aiPath+"/image", `{"baseUrl":"`+srv.URL+`","model":"m","key":"image-key"}`, e.owner, "")
	rec := e.do("POST", aiPath+"/text/test", `{"baseUrl":"`+srv.URL+`","model":"m","keyFrom":"image"}`, e.owner, "")
	if res := decode(t, rec); rec.Code != 200 || res["ok"] != true || res["reply"] != "Why did the egg blush?" {
		t.Fatalf("text test: %d %s", rec.Code, rec.Body.String())
	}
	if got.last() != "Bearer image-key" {
		t.Errorf("Authorization = %q, want the image model's key", got.last())
	}
}
