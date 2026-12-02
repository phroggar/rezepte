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

func run(t *testing.T, m Model) (string, []string, error) {
	t.Helper()
	var deltas []string
	out, err := NewClient().Stream(context.Background(), m, hello, func(s string) { deltas = append(deltas, s) })
	return out, deltas, err
}

func TestStreamJoinsChunks(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("Omas "), content("Apfelkuchen\n"), content("…"), "[DONE]")
	})
	out, deltas, err := run(t, m)
	if err != nil || out != "Omas Apfelkuchen\n…" || len(deltas) != 3 {
		t.Fatalf("got %q %q %v", out, deltas, err)
	}
}

func TestStreamStripsLeadingThink(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("\n<thi"), content("nk>hmm </th"), content("ink>\n\n"), content("```recipe\n"), content("x\n```"), "[DONE]")
	})
	out, deltas, err := run(t, m)
	if err != nil || out != "```recipe\nx\n```" {
		t.Fatalf("got %q %v", out, err)
	}
	if strings.Join(deltas, "") != out || deltas[0] != "```recipe\n" {
		t.Fatalf("deltas %q", deltas)
	}
}

func TestStreamDropsReasoning(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, `{"choices":[{"delta":{"role":"assistant"}}]}`,
			`{"choices":[{"delta":{"reasoning_content":"think"}}]}`,
			`{"choices":[{"delta":{"reasoning":"more"}}]}`,
			content("ok"), "[DONE]")
	})
	out, deltas, err := run(t, m)
	if err != nil || out != "ok" || len(deltas) != 1 {
		t.Fatalf("got %q %q %v", out, deltas, err)
	}
}

func TestStreamSendsNoAuthWithoutKey(t *testing.T) {
	var auth atomic.Value
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		auth.Store(r.Header.Get("Authorization"))
		sse(w, content("ok"))
	})
	if _, _, err := run(t, m); err != nil || auth.Load() != "" {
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
	if _, _, err := run(t, m); err != nil || auth.Load() != "Bearer sk-1" {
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
	if _, err := NewClient().Stream(context.Background(), m, req, func(string) {}); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(got)
	want := `{"messages":[{"content":"sys","role":"system"},{"content":[{"text":"read","type":"text"},{"image_url":{"url":"data:image/jpeg;base64,AQID"},"type":"image_url"}],"role":"user"}],"model":"m","reasoning_effort":"none","stream":true,"temperature":0.2}`
	if method != http.MethodPost || path != "/v1/chat/completions" || string(b) != want {
		t.Fatalf("%s %s\n%s", method, path, b)
	}
}

func TestStreamKeepsTheBaseURLsQuery(t *testing.T) {
	var got string
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		got = r.URL.RequestURI()
		sse(w, content("ok"))
	})
	base, err := NormalizeBaseURL(m.BaseURL + "/openai/v1/chat/completions/?api-version=2024-10#x")
	if err != nil {
		t.Fatal(err)
	}
	m.BaseURL = base
	if _, _, err := run(t, m); err != nil {
		t.Fatal(err)
	}
	if got != "/openai/v1/chat/completions?api-version=2024-10" {
		t.Fatalf("request to %s from base %s", got, base)
	}
}

func TestStreamDoesNotFollowRedirects(t *testing.T) {
	var hit atomic.Bool
	second := fake(t, func(w http.ResponseWriter, _ *http.Request) { hit.Store(true); sse(w, content("ok")) })
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, second.BaseURL+"/chat/completions", http.StatusTemporaryRedirect)
	})
	if _, _, err := run(t, m); !errors.Is(err, ErrUnreachable) || hit.Load() {
		t.Fatalf("err %v hit %v", err, hit.Load())
	}
}

func TestStreamRefusesLinkLocal(t *testing.T) {
	for _, base := range []string{"http://169.254.169.254", "http://[::ffff:169.254.169.254]", "http://[fe80::1]", "http://[fd00:ec2::254]"} {
		start := time.Now()
		_, _, err := run(t, Model{BaseURL: base, ModelID: "m"})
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
	_, _, err := run(t, m)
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
	if _, _, err := run(t, m); !errors.Is(err, ErrTimeout) || errors.Is(err, context.Canceled) {
		t.Fatalf("err %v", err)
	}
}

// Keep-alives reset the idle timer but not the cap on the whole stream.
func TestStreamTotalTimeout(t *testing.T) {
	timeouts(t, time.Second, 50*time.Millisecond)
	s := streamTimeout
	streamTimeout = 150 * time.Millisecond
	t.Cleanup(func() { streamTimeout = s })
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		sse(w, content("a"))
		for {
			_, _ = io.WriteString(w, ": keep-alive\n\n")
			w.(http.Flusher).Flush()
			select {
			case <-time.After(20 * time.Millisecond):
			case <-r.Context().Done():
				return
			}
		}
	})
	if _, _, err := run(t, m); !errors.Is(err, ErrTimeout) || errors.Is(err, context.Canceled) {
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
	if _, _, err := run(t, m); !errors.Is(err, ErrTimeout) || errors.Is(err, context.Canceled) {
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
	if out, _, err := run(t, m); err != nil || out != "ok" {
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
		if out, err := c.Stream(context.Background(), m, hello, func(string) {}); err != nil || out != "ok" {
			t.Fatalf("got %q %v", out, err)
		}
	}
	if calls.Load() != 3 || withEffort.Load() != 1 {
		t.Fatalf("calls %d with effort %d", calls.Load(), withEffort.Load())
	}
}

func TestStreamRetriesWithoutTemperature(t *testing.T) {
	var calls atomic.Int32
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		b, _ := io.ReadAll(r.Body)
		if strings.Contains(string(b), `"temperature"`) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"`+"`temperature`"+` is deprecated for this model."}}`)
			return
		}
		if !strings.Contains(string(b), "reasoning_effort") {
			t.Errorf("reasoning_effort dropped with temperature: %s", b)
		}
		sse(w, content("ok"))
	})
	if out, _, err := run(t, m); err != nil || out != "ok" || calls.Load() != 2 {
		t.Fatalf("got %q %v after %d calls", out, err, calls.Load())
	}
}

func TestStreamKeepsSlowButSteady(t *testing.T) {
	timeouts(t, time.Second, 200*time.Millisecond)
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		for range 7 {
			sse(w, content("a"))
			time.Sleep(30 * time.Millisecond)
		}
		sse(w, "[DONE]")
	})
	if out, _, err := run(t, m); err != nil || out != "aaaaaaa" {
		t.Fatalf("got %q %v", out, err)
	}
}

func TestStreamErrorCarriesNoStatus(t *testing.T) {
	// OpenRouter and LiteLLM report an upstream failure inside a 200 stream.
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("a"), `{"error":{"message":"upstream down"}}`)
	})
	_, _, err := run(t, m)
	var pe *ProviderError
	if !errors.Is(err, ErrRefused) || !errors.As(err, &pe) || pe.Status != 0 || pe.Message != "upstream down" {
		t.Fatalf("got %v", err)
	}
}

func TestStreamCancel(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		sse(w, content("a"))
		<-r.Context().Done()
	})
	ctx, cancel := context.WithCancel(context.Background())
	start := time.Now()
	_, err := NewClient().Stream(ctx, m, hello, func(string) { cancel() })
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
	if _, _, err := run(t, m); !errors.Is(err, ErrTooLong) {
		t.Fatalf("err %v", err)
	}
}

func TestStreamEmpty(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, content("<think>only thinking</think>\n"), "[DONE]")
	})
	if _, _, err := run(t, m); !errors.Is(err, ErrEmpty) {
		t.Fatalf("err %v", err)
	}
}

func TestStreamNullErrorIsNoError(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		sse(w, `{"choices":[{"delta":{"content":"o"}}],"error":null}`, `{"choices":[{"delta":{"content":"k"}}],"error":null}`, "[DONE]")
	})
	if out, _, err := run(t, m); err != nil || out != "ok" {
		t.Fatalf("got %q %v", out, err)
	}
}
