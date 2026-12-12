package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/s-frei/rezepte/service/internal/ai"
)

// TestCache asks a stub model through ask with --cache on: an unchanged
// request is asked once, a changed template only where it changes the
// request, another run anew, and a kept answer comes back as it was asked.
func TestCache(t *testing.T) {
	var calls atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/tags" {
			_, _ = io.WriteString(w, `{"models":[{"name":"m:latest","digest":"sha256:abc"}]}`)
			return
		}
		n := calls.Add(1)
		body, _ := io.ReadAll(r.Body)
		finish := "stop"
		if strings.Contains(string(body), "cut me") {
			finish = "length"
		}
		chunk, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": fmt.Sprintf("answer %d", n)}, "finish_reason": finish}}})
		_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", chunk)
	}))
	t.Cleanup(srv.Close)
	m := ai.Model{BaseURL: srv.URL + "/v1", ModelID: "m"}
	c := ai.NewClient()

	oldDir, oldRun, oldDigest := cacheDir, runIndex, modelDigest
	t.Cleanup(func() { cacheDir, runIndex, modelDigest = oldDir, oldRun, oldDigest })
	cacheDir, runIndex = t.TempDir(), 1
	if modelDigest = ollamaDigest(m.BaseURL, m.ModelID); modelDigest != "sha256:abc" {
		t.Fatalf("digest %q, want the one /api/tags lists for m:latest", modelDigest)
	}

	cases := func(tmpl string) []ai.Request {
		return []ai.Request{
			{System: tmpl, User: []ai.Part{{Text: "Suppe"}}},
			{System: tmpl, User: []ai.Part{{Text: "Kuchen"}, {Image: []byte("\xff\xd8\xff page"), MIME: "image/jpeg"}}},
			{System: "list", User: []ai.Part{{Text: "Milch, cut me"}}, MaxTokens: 10},
		}
	}
	type answer struct {
		text string
		err  error
	}
	ran := func(reqs []ai.Request) (asked int64, got []answer) {
		before := calls.Load()
		for _, req := range reqs {
			a, _, err := ask(io.Discard, c, m, req, "id")
			got = append(got, answer{a, err})
		}
		return calls.Load() - before, got
	}

	asked, first := ran(cases("recipe v1"))
	if asked != 3 {
		t.Fatalf("first run asked %d of 3", asked)
	}
	if !errors.Is(first[2].err, ai.ErrCut) {
		t.Fatalf("the cut answer returned %v", first[2].err)
	}
	asked, again := ran(cases("recipe v1"))
	if asked != 0 {
		t.Errorf("an identical run asked %d", asked)
	}
	for i := range first {
		if again[i].text != first[i].text || !errors.Is(again[i].err, first[i].err) {
			t.Errorf("case %d replayed %+v, asked %+v", i, again[i], first[i])
		}
	}
	if asked, _ := ran(cases("recipe v2")); asked != 2 {
		t.Errorf("a changed template asked %d, want only its 2 cases", asked)
	}
	runIndex = 2
	asked, second := ran(cases("recipe v1"))
	if asked != 3 {
		t.Errorf("run 2 asked %d of 3", asked)
	}
	if second[0].text == first[0].text {
		t.Error("run 2 shares run 1's answer")
	}
	runIndex, modelDigest = 1, "sha256:other"
	if asked, _ := ran(cases("recipe v1")); asked != 3 {
		t.Errorf("another model build asked %d of 3", asked)
	}
	modelDigest, recache = "sha256:abc", true
	t.Cleanup(func() { recache = false })
	if asked, _ := ran(cases("recipe v1")); asked != 3 {
		t.Errorf("--recache asked %d of 3", asked)
	}
}
