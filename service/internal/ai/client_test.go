package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// sse writes each payload as a data line, flushing after each.
func sse(w http.ResponseWriter, payloads ...string) {
	w.Header().Set("Content-Type", "text/event-stream")
	for _, p := range payloads {
		_, _ = fmt.Fprintf(w, "data: %s\n\n", p)
		w.(http.Flusher).Flush()
	}
}

func content(s string) string {
	b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": s}}}})
	return string(b)
}

func fake(t *testing.T, h http.HandlerFunc) Model {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return Model{BaseURL: srv.URL, ModelID: "m"}
}

func timeouts(t *testing.T, first, idle time.Duration) {
	t.Helper()
	f, i := firstByteTimeout, idleTimeout
	firstByteTimeout, idleTimeout = first, idle
	t.Cleanup(func() { firstByteTimeout, idleTimeout = f, i })
}

var hello = Request{System: "sys", User: []Part{{Text: "hi"}}}

func run(t *testing.T, m Model) (string, []string, int, error) {
	t.Helper()
	var deltas []string
	alive := 0
	out, err := NewClient().Stream(context.Background(), m, hello, func(s string) { deltas = append(deltas, s) }, func() { alive++ })
	return out, deltas, alive, err
}

func TestStreamJoinsChunks(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("Omas "), content("Apfelkuchen\n"), content("…"), "[DONE]")
	})
	out, deltas, _, err := run(t, m)
	if err != nil || out != "Omas Apfelkuchen\n…" || len(deltas) != 3 {
		t.Fatalf("got %q %q %v", out, deltas, err)
	}
}

func TestStreamStripsLeadingThink(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("\n<thi"), content("nk>hmm </th"), content("ink>\n\n"), content("```recipe\n"), content("x\n```"), "[DONE]")
	})
	out, deltas, _, err := run(t, m)
	if err != nil || out != "```recipe\nx\n```" {
		t.Fatalf("got %q %v", out, err)
	}
	if strings.Join(deltas, "") != out || deltas[0] != "```recipe\n" {
		t.Fatalf("deltas %q", deltas)
	}
}

func TestStripThink(t *testing.T) {
	for in, want := range map[string]string{
		"<think>a</think>\nb": "b",
		" <think>a</think>b":  "b",
		"b<think>a</think>":   "b<think>a</think>",
		"<think>never closed": "",
		"plain":               "plain",
		"<thinking>x":         "<thinking>x",
	} {
		if got := StripThink(in); got != want {
			t.Errorf("StripThink(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestStreamReasoningIsAlive(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, `{"choices":[{"delta":{"role":"assistant"}}]}`,
			`{"choices":[{"delta":{"reasoning_content":"think"}}]}`,
			`{"choices":[{"delta":{"reasoning":"more"}}]}`,
			content("ok"), "[DONE]")
	})
	out, deltas, alive, err := run(t, m)
	if err != nil || out != "ok" || len(deltas) != 1 || alive < 3 {
		t.Fatalf("got %q %q alive=%d %v", out, deltas, alive, err)
	}
}

func TestStreamSendsNoAuthWithoutKey(t *testing.T) {
	var auth atomic.Value
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		auth.Store(r.Header.Get("Authorization"))
		sse(w, content("ok"))
	})
	if _, _, _, err := run(t, m); err != nil || auth.Load() != "" {
		t.Fatalf("auth %q %v", auth.Load(), err)
	}
}

func TestStreamSendsBearerKey(t *testing.T) {
	var auth atomic.Value
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		auth.Store(r.Header.Get("Authorization"))
		sse(w, content("ok"))
	})
	m.Key = "sk-1"
	if _, _, _, err := run(t, m); err != nil || auth.Load() != "Bearer sk-1" {
		t.Fatalf("auth %q %v", auth.Load(), err)
	}
}

func TestStreamRequestShape(t *testing.T) {
	var got map[string]any
	var method, path string
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&got)
		sse(w, content("ok"))
	})
	m.BaseURL += "/v1"
	req := Request{System: "sys", User: []Part{{Text: "read"}, {Image: []byte{1, 2, 3}, MIME: "image/jpeg"}}}
	if _, err := NewClient().Stream(context.Background(), m, req, func(string) {}, func() {}); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(got)
	want := `{"messages":[{"content":"sys","role":"system"},{"content":[{"text":"read","type":"text"},{"image_url":{"url":"data:image/jpeg;base64,AQID"},"type":"image_url"}],"role":"user"}],"model":"m","reasoning_effort":"none","stream":true,"temperature":0.2}`
	if method != http.MethodPost || path != "/v1/chat/completions" || string(b) != want {
		t.Fatalf("%s %s\n%s", method, path, b)
	}
}

func TestStreamDoesNotFollowRedirects(t *testing.T) {
	var hit atomic.Bool
	second := fake(t, func(w http.ResponseWriter, _ *http.Request) { hit.Store(true); sse(w, content("ok")) })
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, second.BaseURL+"/chat/completions", http.StatusTemporaryRedirect)
	})
	if _, _, _, err := run(t, m); !errors.Is(err, ErrUnreachable) || hit.Load() {
		t.Fatalf("err %v hit %v", err, hit.Load())
	}
}

func TestStreamRefusesLinkLocal(t *testing.T) {
	for _, base := range []string{"http://169.254.169.254", "http://[::ffff:169.254.169.254]", "http://[fe80::1]"} {
		start := time.Now()
		_, _, _, err := run(t, Model{BaseURL: base, ModelID: "m"})
		if !errors.Is(err, ErrUnreachable) || !strings.Contains(err.Error(), "link-local") || time.Since(start) > time.Second {
			t.Errorf("%s: %v after %s", base, err, time.Since(start))
		}
	}
}

func TestStreamProviderError(t *testing.T) {
	long := strings.Repeat("x", 500)
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = fmt.Fprintf(w, `{"error":{"message":"bad key %s","type":"invalid_request_error"}}`, long)
	})
	_, _, _, err := run(t, m)
	var pe *ProviderError
	if !errors.Is(err, ErrRefused) || !errors.As(err, &pe) || pe.Status != 401 {
		t.Fatalf("err %v", err)
	}
	if !strings.HasPrefix(pe.Message, "bad key x") || len([]rune(pe.Message)) != 300 {
		t.Fatalf("message %q (%d)", pe.Message, len(pe.Message))
	}
}

func TestStreamIdleTimeout(t *testing.T) {
	timeouts(t, time.Second, 50*time.Millisecond)
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		sse(w, content("a"))
		select {
		case <-time.After(time.Second):
		case <-r.Context().Done():
		}
	})
	if _, _, _, err := run(t, m); !errors.Is(err, ErrTimeout) || errors.Is(err, context.Canceled) {
		t.Fatalf("err %v", err)
	}
}

func TestStreamFirstByteTimeout(t *testing.T) {
	timeouts(t, 50*time.Millisecond, time.Second)
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		select {
		case <-time.After(time.Second):
		case <-r.Context().Done():
		}
	})
	if _, _, _, err := run(t, m); !errors.Is(err, ErrTimeout) || errors.Is(err, context.Canceled) {
		t.Fatalf("err %v", err)
	}
}

func TestStreamSilentStartUsesFirstByteTimeout(t *testing.T) {
	timeouts(t, time.Second, 50*time.Millisecond)
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		time.Sleep(100 * time.Millisecond)
		sse(w, content("ok"), "[DONE]")
	})
	if out, _, _, err := run(t, m); err != nil || out != "ok" {
		t.Fatalf("got %q %v", out, err)
	}
}

func TestStreamRetriesWithoutReasoningEffort(t *testing.T) {
	var calls, withEffort atomic.Int32
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		b, _ := io.ReadAll(r.Body)
		if strings.Contains(string(b), "reasoning_effort") {
			withEffort.Add(1)
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}`)
			return
		}
		sse(w, content("ok"))
	})
	c := NewClient()
	for range 2 {
		if out, err := c.Stream(context.Background(), m, hello, func(string) {}, func() {}); err != nil || out != "ok" {
			t.Fatalf("got %q %v", out, err)
		}
	}
	if calls.Load() != 3 || withEffort.Load() != 1 {
		t.Fatalf("calls %d with effort %d", calls.Load(), withEffort.Load())
	}
}

func TestStreamKeepsSlowButSteady(t *testing.T) {
	timeouts(t, time.Second, 50*time.Millisecond)
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		for range 7 {
			sse(w, content("a"))
			time.Sleep(30 * time.Millisecond)
		}
		sse(w, "[DONE]")
	})
	if out, _, _, err := run(t, m); err != nil || out != "aaaaaaa" {
		t.Fatalf("got %q %v", out, err)
	}
}

func TestStreamCancel(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		sse(w, content("a"))
		<-r.Context().Done()
	})
	ctx, cancel := context.WithCancel(context.Background())
	start := time.Now()
	_, err := NewClient().Stream(ctx, m, hello, func(string) { cancel() }, func() {})
	if !errors.Is(err, context.Canceled) || time.Since(start) > time.Second {
		t.Fatalf("err %v after %s", err, time.Since(start))
	}
}

func TestStreamTooLong(t *testing.T) {
	chunk := content(strings.Repeat("x", 1024))
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		for range 65 {
			sse(w, chunk)
		}
		sse(w, "[DONE]")
	})
	if _, _, _, err := run(t, m); !errors.Is(err, ErrTooLong) {
		t.Fatalf("err %v", err)
	}
}

func TestStreamEmpty(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("<think>only thinking</think>\n"), "[DONE]")
	})
	if _, _, _, err := run(t, m); !errors.Is(err, ErrEmpty) {
		t.Fatalf("err %v", err)
	}
}

func TestStreamNullErrorIsNoError(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, `{"choices":[{"delta":{"content":"o"}}],"error":null}`, `{"choices":[{"delta":{"content":"k"}}],"error":null}`, "[DONE]")
	})
	if out, _, _, err := run(t, m); err != nil || out != "ok" {
		t.Fatalf("got %q %v", out, err)
	}
}
