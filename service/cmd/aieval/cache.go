package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
)

// cacheDir, when set (--cache), keeps each answer the model gave under
// cacheKey, so a run asks only the requests it has no answer for; recache
// asks every request again and overwrites what it kept.
var (
	cacheDir    string
	recache     bool
	runIndex    int    // the run being asked, 1 to --runs: each run keeps its own sample
	modelDigest string // the Ollama model build, "" where the host does not say
	nCached     atomic.Int64
	nAsked      atomic.Int64
)

// cached is one kept answer: the text, how the stream ended ("", "cut" or
// "empty") and how long it took when it was asked.
type cached struct {
	Answer  string
	End     string
	Seconds float64
}

// cacheKey hashes the exact body sent for req, the host it goes to, the
// model's build and the run, so any change to a prompt, a case, the
// request code or the host misses.
func cacheKey(m ai.Model, req ai.Request) (string, error) {
	body, err := ai.Body(m, req)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	fmt.Fprintf(h, "%s\n%s\n%d\n", m.BaseURL, modelDigest, runIndex)
	h.Write(body)
	return hex.EncodeToString(h.Sum(nil)), nil
}

// readCached returns the kept answer for key; a missing or unreadable
// file is a miss.
func readCached(key string) (cached, bool) {
	var e cached
	b, err := os.ReadFile(filepath.Join(cacheDir, key+".json"))
	if err != nil || json.Unmarshal(b, &e) != nil {
		return cached{}, false
	}
	return e, true
}

// writeCached keeps an answer the scorer reads: a whole, a cut or an empty
// one. A failed request is never kept, so the next run asks it again.
func writeCached(key, answer string, total time.Duration, err error) error {
	e := cached{Answer: answer, Seconds: total.Seconds()}
	switch {
	case errors.Is(err, ai.ErrCut):
		e.End = "cut"
	case errors.Is(err, ai.ErrEmpty):
		e.End = "empty"
	case err != nil:
		return nil
	}
	b, err := json.Marshal(e)
	if err != nil {
		return fmt.Errorf("encode cached answer: %w", err)
	}
	if err := os.WriteFile(filepath.Join(cacheDir, key+".json"), b, 0o600); err != nil {
		return fmt.Errorf("keep answer: %w", err)
	}
	return nil
}

// err is how the kept answer's stream ended, as Stream returned it.
func (e cached) err() error {
	switch e.End {
	case "cut":
		return ai.ErrCut
	case "empty":
		return ai.ErrEmpty
	}
	return nil
}

// ollamaDigest is the digest Ollama's /api/tags lists for the model at
// base, or "" when the host is no Ollama or does not answer.
func ollamaDigest(base, model string) string {
	hc := &http.Client{Timeout: 5 * time.Second}
	resp, err := hc.Get(strings.TrimSuffix(base, "/v1") + "/api/tags") //nolint:gosec // G704: the developer's own --base-url, which the eval asks anyway
	if err != nil {
		return ""
	}
	defer func() { _ = resp.Body.Close() }()
	var tags struct {
		Models []struct{ Name, Digest string }
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&tags) != nil {
		return ""
	}
	for _, t := range tags.Models {
		if t.Name == model || t.Name == model+":latest" {
			return t.Digest
		}
	}
	return ""
}
