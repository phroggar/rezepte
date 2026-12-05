package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// writeSSE writes each payload as a data line, flushing after each.
func writeSSE(w http.ResponseWriter, payloads ...string) {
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

// Each case is a stream in and the answer, deltas and Authorization out.
func TestStreamReads(t *testing.T) {
	for name, tc := range map[string]struct {
		payloads []string
		key      string
		out      string
		deltas   []string
		err      error
		errText  string
	}{
		"joins chunks": {
			payloads: []string{content("Omas "), content("Apfelkuchen\n"), content("…"), "[DONE]"},
			out:      "Omas Apfelkuchen\n…", deltas: []string{"Omas ", "Apfelkuchen\n", "…"},
		},
		"strips a leading think": {
			payloads: []string{content("\n<thi"), content("nk>hmm </th"), content("ink>\n\n"), content("```recipe\n"), content("x\n```"), "[DONE]"},
			out:      "```recipe\nx\n```", deltas: []string{"```recipe\n", "x\n```"},
		},
		"drops reasoning": {
			payloads: []string{`{"choices":[{"delta":{"role":"assistant"}}]}`, `{"choices":[{"delta":{"reasoning_content":"think"}}]}`,
				`{"choices":[{"delta":{"reasoning":"more"}}]}`, content("ok"), "[DONE]"},
			out: "ok", deltas: []string{"ok"},
		},
		"sends the key as a bearer": {payloads: []string{content("ok")}, key: "sk-1", out: "ok", deltas: []string{"ok"}},
		"a null error is none": {
			payloads: []string{`{"choices":[{"delta":{"content":"o"}}],"error":null}`, `{"choices":[{"delta":{"content":"k"}}],"error":null}`, "[DONE]"},
			out:      "ok", deltas: []string{"o", "k"},
		},
		// OpenRouter and LiteLLM report an upstream failure inside a 200 stream.
		"an error in the stream has no status": {
			payloads: []string{content("a"), `{"error":{"message":"upstream down"}}`},
			err:      ErrRefused, errText: "provider answered: upstream down",
		},
		// Mistral sends content as a list of parts.
		"reads content parts": {
			payloads: []string{`{"choices":[{"delta":{"content":[{"type":"text","text":"o"},{"type":"thinking","thinking":"hm"}]}}]}`, content("k"), "[DONE]"},
			out:      "ok", deltas: []string{"o", "k"},
		},
		"no [DONE] still answers": {payloads: []string{content("ok")}, out: "ok", deltas: []string{"ok"}},
		"cut at the length limit": {
			payloads: []string{content("Mehl\n"), `{"choices":[{"delta":{"content":"Zuc"},"finish_reason":"length"}]}`, "[DONE]"},
			err:      ErrCut,
		},
		"too long":               {payloads: append(slices.Repeat([]string{content(strings.Repeat("x", 1024))}, 65), "[DONE]"), err: ErrTooLong},
		"only thinking is empty": {payloads: []string{content("<think>only thinking</think>\n"), "[DONE]"}, err: ErrEmpty},
	} {
		t.Run(name, func(t *testing.T) {
			var auth atomic.Value
			m := fake(t, func(w http.ResponseWriter, r *http.Request) {
				auth.Store(r.Header.Get("Authorization"))
				writeSSE(w, tc.payloads...)
			})
			m.Key = tc.key
			out, deltas, err := run(t, m)
			if tc.err != nil {
				if !errors.Is(err, tc.err) || !strings.Contains(err.Error(), tc.errText) {
					t.Fatalf("err %v, want %v %q", err, tc.err, tc.errText)
				}
				return
			}
			if err != nil || out != tc.out || !slices.Equal(deltas, tc.deltas) {
				t.Fatalf("got %q %q %v", out, deltas, err)
			}
			want := "" // without a key, no header
			if tc.key != "" {
				want = "Bearer " + tc.key
			}
			if auth.Load() != want {
				t.Fatalf("Authorization %q, want %q", auth.Load(), want)
			}
		})
	}
}

func TestStreamRequestShape(t *testing.T) {
	var got map[string]any
	var method, path string
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&got)
		writeSSE(w, content("ok"))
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
		writeSSE(w, content("ok"))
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
	second := fake(t, func(w http.ResponseWriter, _ *http.Request) { hit.Store(true); writeSSE(w, content("ok")) })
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
		writeSSE(w, content("a"))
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
		writeSSE(w, content("a"))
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
		writeSSE(w, content("ok"), "[DONE]")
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
		writeSSE(w, content("ok"))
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
		writeSSE(w, content("ok"))
	})
	if out, _, err := run(t, m); err != nil || out != "ok" || calls.Load() != 2 {
		t.Fatalf("got %q %v after %d calls", out, err, calls.Load())
	}
}

func TestStreamKeepsSlowButSteady(t *testing.T) {
	timeouts(t, time.Second, 200*time.Millisecond)
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		for range 7 {
			writeSSE(w, content("a"))
			time.Sleep(30 * time.Millisecond)
		}
		writeSSE(w, "[DONE]")
	})
	if out, _, err := run(t, m); err != nil || out != "aaaaaaa" {
		t.Fatalf("got %q %v", out, err)
	}
}

func TestStreamCancel(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		writeSSE(w, content("a"))
		<-r.Context().Done()
	})
	ctx, cancel := context.WithCancel(context.Background())
	start := time.Now()
	_, err := NewClient().Stream(ctx, m, hello, func(string) { cancel() })
	if !errors.Is(err, context.Canceled) || time.Since(start) > time.Second {
		t.Fatalf("err %v after %s", err, time.Since(start))
	}
}

func TestStreamCutKeepsTheText(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		writeSSE(w, content("Mehl\n"), `{"choices":[{"delta":{"content":"Zuc"},"finish_reason":"length"}]}`)
	})
	if out, _, err := run(t, m); !errors.Is(err, ErrCut) || out != "Mehl\nZuc" {
		t.Fatalf("got %q %v", out, err)
	}
}

// A status that says "not now" is worth a retry; any other 4xx is refused.
func TestStreamRetryableStatus(t *testing.T) {
	for status, want := range map[int]error{
		http.StatusRequestTimeout: ErrUnreachable, http.StatusTooManyRequests: ErrUnreachable,
		http.StatusBadGateway: ErrUnreachable, http.StatusForbidden: ErrRefused, http.StatusNotFound: ErrRefused,
	} {
		m := fake(t, func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "no", status) })
		_, _, err := run(t, m)
		var pe *ProviderError
		if !errors.Is(err, want) || !errors.As(err, &pe) || pe.Status != status || cause(err) != "" {
			t.Errorf("%d: %v", status, err)
		}
	}
}

func TestStreamRetriesWithoutAFieldA422Names(t *testing.T) {
	var calls atomic.Int32
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		b, _ := io.ReadAll(r.Body)
		if strings.Contains(string(b), "reasoning_effort") {
			w.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = io.WriteString(w, `{"detail":[{"loc":["body","reasoning_effort"],"msg":"Extra inputs are not permitted"}]}`)
			return
		}
		writeSSE(w, content("ok"))
	})
	if out, _, err := run(t, m); err != nil || out != "ok" || calls.Load() != 2 {
		t.Fatalf("got %q %v after %d calls", out, err, calls.Load())
	}
}

// The log's cause names no query: a provider may take a secret there.
func TestCauseHidesTheQuery(t *testing.T) {
	_, _, err := run(t, Model{BaseURL: "http://127.0.0.1:1/v1?key=secret", ModelID: "m"})
	if !errors.Is(err, ErrUnreachable) || strings.Contains(err.Error(), "secret") || !strings.Contains(cause(err), "connection refused") {
		t.Fatalf("err %v, cause %q", err, cause(err))
	}
}
