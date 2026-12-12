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
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/recipe"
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
		"sends the key as a bearer": {payloads: []string{content("ok"), "[DONE]"}, key: "sk-1", out: "ok", deltas: []string{"ok"}},
		"a null error is none": {
			payloads: []string{`{"choices":[{"delta":{"content":"o"}}],"error":null}`, `{"choices":[{"delta":{"content":"k"}}],"error":null}`, "[DONE]"},
			out:      "ok", deltas: []string{"o", "k"},
		},
		// Mistral sends content as a list of parts.
		"reads content parts": {
			payloads: []string{`{"choices":[{"delta":{"content":[{"type":"text","text":"o"},{"type":"thinking","thinking":"hm"}]}}]}`, content("k"), "[DONE]"},
			out:      "ok", deltas: []string{"o", "k"},
		},
		// A dropped connection ends the body cleanly, so only [DONE] or a
		// finish_reason tells a whole answer from a part.
		"ends without [DONE] or a finish_reason is cut": {payloads: []string{content("ok")}, err: ErrCut},
		"a finish_reason without [DONE] answers": {
			payloads: []string{`{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}`},
			out:      "ok", deltas: []string{"ok"},
		},
		"only reasoning, then the length limit, is cut": {
			payloads: []string{`{"choices":[{"delta":{"reasoning_content":"think"}}]}`, `{"choices":[{"delta":{},"finish_reason":"length"}]}`, "[DONE]"},
			err:      ErrCut,
		},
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
				if !errors.Is(err, tc.err) {
					t.Fatalf("err %v, want %v", err, tc.err)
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
		writeSSE(w, content("ok"), "[DONE]")
	})
	m.BaseURL += "/v1"
	req := Request{System: "sys", User: []Part{{Text: "read"}, {Image: []byte{1, 2, 3}, MIME: "image/jpeg"}}}
	if _, err := NewClient().Stream(context.Background(), m, req, func(string) {}); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(got)
	want := `{"messages":[{"content":"sys","role":"system"},{"content":[{"text":"read","type":"text"},{"image_url":{"url":"data:image/jpeg;base64,AQID"},"type":"image_url"}],"role":"user"}],"model":"m","reasoning_effort":"none","stream":true,"temperature":0}`
	if method != http.MethodPost || path != "/v1/chat/completions" || string(b) != want {
		t.Fatalf("%s %s\n%s", method, path, b)
	}
	// Photos and a schema read at 0, which the eval measured better; text at 0.2.
	if tmp := chatBody(m, Request{User: []Part{{Text: "x"}}}, nil).Temperature; tmp == nil || *tmp != 0.2 {
		t.Errorf("a text request's temperature %v, want 0.2", tmp)
	}
	if tmp := chatBody(m, Request{User: []Part{{Text: "x"}}, Schema: map[string]any{}}, nil).Temperature; tmp == nil || *tmp != 0 {
		t.Errorf("a schema request's temperature %v, want 0", tmp)
	}
}

// The model is never given tools: no request names tools, tool_choice,
// functions or any other field that lets an answer act, so a planted
// instruction can at worst write text the member reviews. A new top-level
// field must be added here on purpose.
func TestBodyGivesNoTools(t *testing.T) {
	allowed := []string{"model", "messages", "stream", "temperature", "reasoning_effort", "response_format", "max_tokens", "max_completion_tokens"}
	for name, req := range map[string]Request{
		"plain":  {System: "sys", User: []Part{{Text: "x"}}, Reason: true, MaxTokens: 100},
		"schema": {User: []Part{{Text: "x"}}, Schema: map[string]any{"type": "object"}, MaxTokens: 100},
		"image":  {User: []Part{{Text: "x"}, {Image: []byte{1}, MIME: "image/jpeg"}}},
	} {
		b, err := Body(Model{BaseURL: "http://x", ModelID: "m"}, req)
		if err != nil {
			t.Fatal(err)
		}
		var got map[string]json.RawMessage
		if err := json.Unmarshal(b, &got); err != nil {
			t.Fatal(err)
		}
		for k := range got {
			if !slices.Contains(allowed, k) {
				t.Errorf("%s: body field %q is not one a chat request may send", name, k)
			}
		}
	}
}

func TestStreamKeepsTheBaseURLsQuery(t *testing.T) {
	var got string
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		got = r.URL.RequestURI()
		writeSSE(w, content("ok"), "[DONE]")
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
	second := fake(t, func(w http.ResponseWriter, _ *http.Request) { hit.Store(true); writeSSE(w, content("ok"), "[DONE]") })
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
		writeSSE(w, content("ok"), "[DONE]")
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
		writeSSE(w, content("ok"), "[DONE]")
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

// A status that says "not now" is worth a retry; any other 4xx or 5xx is
// refused.
func TestStreamRetryableStatus(t *testing.T) {
	for status, want := range map[int]error{
		http.StatusRequestTimeout: ErrUnreachable, http.StatusTooManyRequests: ErrUnreachable,
		http.StatusBadGateway: ErrUnreachable, http.StatusServiceUnavailable: ErrUnreachable,
		http.StatusForbidden: ErrRefused, http.StatusNotFound: ErrRefused, http.StatusInternalServerError: ErrRefused,
	} {
		m := fake(t, func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "no", status) })
		_, _, err := run(t, m)
		var pe *ProviderError
		if !errors.Is(err, want) || !errors.As(err, &pe) || pe.Status != status || cause(err) != "" {
			t.Errorf("%d: %v", status, err)
		}
	}
}

// OpenRouter and LiteLLM report an upstream failure inside a 200 stream,
// its status as a numeric error.code, classified like an HTTP status.
func TestStreamErrorInTheStream(t *testing.T) {
	for name, tc := range map[string]struct {
		payload string
		want    error
		status  int
	}{
		"no code":     {`{"error":{"message":"upstream down"}}`, ErrRefused, 0},
		"string code": {`{"error":{"code":"invalid_api_key","message":"upstream down"}}`, ErrRefused, 0},
		"502 retries": {`{"error":{"code":502,"message":"upstream down"},"choices":[{"delta":{"content":""},"finish_reason":"error"}]}`, ErrUnreachable, 502},
		"429 retries": {`{"error":{"code":429,"message":"upstream down"}}`, ErrUnreachable, 429},
		"400 refused": {`{"error":{"code":400,"message":"upstream down"}}`, ErrRefused, 400},
		"500 refused": {`{"error":{"code":500,"message":"upstream down"}}`, ErrRefused, 500},
	} {
		t.Run(name, func(t *testing.T) {
			m := fake(t, func(w http.ResponseWriter, _ *http.Request) { writeSSE(w, content("a"), tc.payload) })
			_, _, err := run(t, m)
			pe, ok := errors.AsType[*ProviderError](err)
			if !errors.Is(err, tc.want) || !ok || pe.Status != tc.status || pe.Message != "upstream down" {
				t.Fatalf("got %v", err)
			}
		})
	}
}

// Ollama's 500 for a model it can no longer run is the provider's answer,
// not an address that cannot be reached: refused, with its words.
func TestStreamOllama500IsRefused(t *testing.T) {
	const msg = "'llama3.2-vision' is no longer compatible with your version of Ollama and has been replaced by a newer version. To re-download, run 'ollama pull llama3.2-vision'"
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, `{"error":"`+msg+`"}`)
	})
	_, _, err := run(t, m)
	pe, ok := errors.AsType[*ProviderError](err)
	if !errors.Is(err, ErrRefused) || !ok || pe.Status != 500 || pe.Message != msg || scanReason(err) != "refused" {
		t.Fatalf("got %v", err)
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
		writeSSE(w, content("ok"), "[DONE]")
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

// A member's own text and a list write let the model reason, which keeps a
// long list's first item; a page scan and a refine ask for none, since
// reasoning loses their shape (ai-models.mdx).
func TestRequestsAskForReasoningByTask(t *testing.T) {
	var got map[string]any
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		got = nil
		_ = json.NewDecoder(r.Body).Decode(&got)
		writeSSE(w, content("ok"), "[DONE]")
	})
	refine := &RefineInput{Lang: "de", Recipe: recipe.Input{Title: "Brot", Servings: 1, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Mehl"}}}}}}
	for _, tc := range []struct {
		name   string
		req    Request
		reason bool
	}{
		{"own text", ScanRequest(Input{Mode: ModeText, Locale: "de", Text: "Brot aus Mehl"}), true},
		{"list", ListRequest("de", "Milch, Brot"), true},
		{"pages", ScanRequest(Input{Mode: ModePhoto, Locale: "de", Photos: []Photo{{Data: []byte{1}, MIME: "image/jpeg"}}}), false},
		{"refine", RefineRequest(Input{Mode: ModeText, Locale: "de", Refine: refine}), false},
	} {
		if _, err := NewClient().Stream(context.Background(), m, tc.req, func(string) {}); err != nil {
			t.Fatal(err)
		}
		if _, none := got["reasoning_effort"]; none == tc.reason {
			t.Errorf("%s: reasoning_effort %v, want reasoning %v", tc.name, got["reasoning_effort"], tc.reason)
		}
	}
}

// A refine sends its schema and a token cap; a provider that refuses
// response_format gets the request again with json_object, then without
// any format, the cap kept, and ReadOps reads whatever shape comes back.
func TestRefineSendsSchemaUntilRefused(t *testing.T) {
	var bodies []map[string]any
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		var got map[string]any
		_ = json.NewDecoder(r.Body).Decode(&got)
		bodies = append(bodies, got)
		if _, ok := got["response_format"]; ok {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"response_format is not supported"}}`)
			return
		}
		writeSSE(w, content("ok"), "[DONE]")
	})
	refine := &RefineInput{Lang: "de", Recipe: recipe.Input{Title: "Brot", Servings: 1, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Mehl"}}}}}}
	req := RefineRequest(Input{Mode: ModeText, Locale: "de", Refine: refine})
	if _, err := NewClient().Stream(context.Background(), m, req, func(string) {}); err != nil {
		t.Fatal(err)
	}
	if len(bodies) != 3 {
		t.Fatalf("%d requests, want 3", len(bodies))
	}
	for i, want := range []string{"json_schema", "json_object", ""} {
		format, _ := bodies[i]["response_format"].(map[string]any)
		if got, _ := format["type"].(string); got != want || bodies[i]["max_tokens"] != float64(req.MaxTokens) {
			t.Errorf("request %d %v, want format %q and the cap", i, bodies[i], want)
		}
	}
}

// A refine's cap grows with what the answer may rewrite: the recipe and
// its pages, up to maxAnswerTokens.
func TestAnswerTokensScaleWithInput(t *testing.T) {
	photo := Part{Image: []byte{1}, MIME: "image/jpeg"}
	for _, tc := range []struct {
		name string
		user []Part
		want int
	}{
		{"nothing", nil, baseAnswerTokens},
		{"text", []Part{{Text: strings.Repeat("a", 400)}}, baseAnswerTokens + 200},
		{"two pages", []Part{{Text: strings.Repeat("a", 400)}, photo, photo}, baseAnswerTokens + 200 + 4*pageTokens},
		{"capped", []Part{photo, photo, photo, photo}, maxAnswerTokens},
	} {
		if got := answerTokens(tc.user); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got, tc.want)
		}
	}
}

// A model whose provider refused reasoning_effort may think in the content,
// so its refines go without the cap.
func TestNoCapOnceReasoningEffortIsRefused(t *testing.T) {
	var bodies []map[string]any
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		var got map[string]any
		_ = json.NewDecoder(r.Body).Decode(&got)
		bodies = append(bodies, got)
		if _, ok := got["reasoning_effort"]; ok {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"unknown field reasoning_effort"}}`)
			return
		}
		writeSSE(w, content("ok"), "[DONE]")
	})
	if _, err := NewClient().Stream(context.Background(), m, Request{User: []Part{{Text: "x"}}, MaxTokens: 1500}, func(string) {}); err != nil {
		t.Fatal(err)
	}
	if len(bodies) != 2 || bodies[0]["max_tokens"] != float64(1500) {
		t.Fatalf("bodies %v, want two, the first capped", bodies)
	}
	if _, ok := bodies[1]["max_tokens"]; ok {
		t.Errorf("retry %v, want no cap", bodies[1])
	}
}

// optionalSent lists the rungs a request body carries, json_object for a
// response_format of that type.
func optionalSent(body map[string]any) []string {
	var sent []string
	for _, f := range rungs {
		if _, ok := body[f]; ok {
			if format, _ := body[f].(map[string]any); format["type"] == "json_object" {
				f = "json_object"
			}
			sent = append(sent, f)
		}
	}
	return sent
}

// A refusal that names no field (a model that cannot turn thinking off
// refusing reasoning_effort "none", a schema rejected for its anyOf) is
// narrowed: each request leaves one more rung out, four at most, and only
// the rung whose leaving out the provider answered is remembered. Refused
// throughout, the first refusal stands; a step never answered ends it with
// its own error, as unreachable.
func TestStreamNarrowsARefusalNamingNoField(t *testing.T) {
	const (
		re, temp, rf, obj = "reasoning_effort", "temperature", "response_format", "json_object"
	)
	refine := Request{User: []Part{{Text: "x"}}, Schema: map[string]any{"type": "object"}, MaxTokens: 1500}
	for _, tc := range []struct {
		name   string
		req    Request
		refuse func(sent []string) int // status for a body sending these rungs, 0 answers
		want   [][]string              // rungs sent, per request over two Streams
	}{
		{"thinking refused", hello, func(s []string) int { return refusedIf(slices.Contains(s, re)) },
			[][]string{{re, temp}, {temp}, {temp}}},
		{"schema refused", refine, func(s []string) int { return refusedIf(slices.Contains(s, rf)) },
			[][]string{{re, temp, rf, "max_tokens"}, {temp, rf}, {temp, obj}, {re, temp, obj, "max_tokens"}}},
		{"another refusal", refine, func([]string) int { return http.StatusBadRequest },
			[][]string{{re, temp, rf, "max_tokens"}, {temp, rf}, {temp, obj}, {temp}, nil, {re, temp, rf, "max_tokens"}, {temp, rf}, {temp, obj}, {temp}, nil}},
		// "not now" is asked again twice, then the narrowing stops
		{"a step unreachable", hello, func(s []string) int {
			return map[bool]int{true: http.StatusBadRequest, false: http.StatusTooManyRequests}[slices.Contains(s, re)]
		}, [][]string{{re, temp}, {temp}, {temp}, {temp}, {re, temp}, {temp}, {temp}, {temp}}},
	} {
		var sent [][]string
		m := fake(t, func(w http.ResponseWriter, r *http.Request) {
			var got map[string]any
			_ = json.NewDecoder(r.Body).Decode(&got)
			s := optionalSent(got)
			sent = append(sent, s)
			if status := tc.refuse(s); status != 0 {
				w.WriteHeader(status)
				_, _ = fmt.Fprintf(w, `{"error":{"message":"invalid think value %d"}}`, len(sent))
				return
			}
			writeSSE(w, content("ok"), "[DONE]")
		})
		c := NewClient()
		for range 2 {
			_, err := c.Stream(context.Background(), m, tc.req, func(string) {})
			switch tc.name {
			case "another refusal":
				if !errors.Is(err, ErrRefused) || !strings.Contains(err.Error(), "think value 1") && !strings.Contains(err.Error(), "think value 6") {
					t.Errorf("%s: err %v, want the first refusal", tc.name, err)
				}
			case "a step unreachable":
				if !errors.Is(err, ErrUnreachable) || errors.Is(err, ErrRefused) {
					t.Errorf("%s: err %v, want the step's unreachable", tc.name, err)
				}
			default:
				if err != nil {
					t.Errorf("%s: err %v", tc.name, err)
				}
			}
		}
		if fmt.Sprint(sent) != fmt.Sprint(tc.want) {
			t.Errorf("%s: sent\n%v, want\n%v", tc.name, sent, tc.want)
		}
	}
}

// Parallel first requests to a model that refuses reasoning_effort without
// naming it narrow one at a time: one probe, while the provider's burst
// limit refuses a second, and the others ask again with what it proved.
func TestStreamNarrowsOncePerModel(t *testing.T) {
	const n = 5
	var mu sync.Mutex
	refusals, probes, answered := 0, 0, false
	allRefused := make(chan struct{})
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		var got map[string]any
		_ = json.NewDecoder(r.Body).Decode(&got)
		mu.Lock()
		if _, ok := got["reasoning_effort"]; ok {
			if refusals++; refusals == n {
				close(allRefused)
			}
			mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"Reasoning is mandatory for this endpoint"}}`)
			return
		}
		if answered {
			mu.Unlock()
			writeSSE(w, content("ok"), "[DONE]")
			return
		}
		if probes++; probes > 1 {
			mu.Unlock()
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		mu.Unlock()
		// The probe answers a while after every first request was refused,
		// so a second probe meanwhile meets the burst limit.
		select {
		case <-allRefused:
		case <-time.After(5 * time.Second):
		}
		time.Sleep(100 * time.Millisecond)
		mu.Lock()
		answered = true
		mu.Unlock()
		writeSSE(w, content("ok"), "[DONE]")
	})
	c := NewClient()
	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := range n {
		wg.Go(func() { _, errs[i] = c.Stream(context.Background(), m, hello, func(string) {}) })
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("request %d: %v", i, err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if probes != 1 || !slices.Equal(c.Refused(m), []string{"reasoning_effort"}) {
		t.Errorf("%d probes, Refused %v; want 1, reasoning_effort", probes, c.Refused(m))
	}
}

// A remembered refusal lapses after refusedFor: one may be the provider's
// passing mood, and the field is asked for again.
func TestRefusalsLapse(t *testing.T) {
	var temps []bool
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		var got map[string]any
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, sent := got["temperature"]
		temps = append(temps, sent)
		if len(temps) == 1 {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"temperature is not supported"}}`)
			return
		}
		writeSSE(w, content("ok"), "[DONE]")
	})
	c := NewClient()
	now := time.Now()
	c.now = func() time.Time { return now }
	for _, after := range []time.Duration{0, refusedFor - time.Second, time.Second} {
		now = now.Add(after)
		if _, err := c.Stream(context.Background(), m, hello, func(string) {}); err != nil {
			t.Fatal(err)
		}
	}
	if fmt.Sprint(temps) != "[true false false true]" || len(c.Refused(m)) != 0 {
		t.Errorf("temperature sent %v, Refused %v; want [true false false true], none", temps, c.Refused(m))
	}
}

func refusedIf(b bool) int {
	if b {
		return http.StatusBadRequest
	}
	return 0
}

// A provider that refuses max_tokens by name (OpenAI's reasoning models)
// gets the cap as max_completion_tokens; refused too, the cap goes.
func TestStreamMovesTheCapToMaxCompletionTokens(t *testing.T) {
	for _, tc := range []struct {
		name string
		both bool
		want [][]string
	}{
		{"max_tokens refused", false, [][]string{{"max_tokens"}, {"max_completion_tokens"}, {"max_completion_tokens"}}},
		{"both refused", true, [][]string{{"max_tokens"}, {"max_completion_tokens"}, nil, nil}},
	} {
		var sent [][]string
		m := fake(t, func(w http.ResponseWriter, r *http.Request) {
			var got map[string]any
			_ = json.NewDecoder(r.Body).Decode(&got)
			var caps []string
			for _, f := range []string{"max_tokens", "max_completion_tokens"} {
				if got[f] == float64(1500) {
					caps = append(caps, f)
				}
			}
			sent = append(sent, caps)
			switch {
			case slices.Contains(caps, "max_tokens"):
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"error":{"message":"Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."}}`)
			case tc.both && len(caps) > 0:
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"error":{"message":"Unsupported parameter: 'max_completion_tokens'"}}`)
			default:
				writeSSE(w, content("ok"), "[DONE]")
			}
		})
		c := NewClient()
		for range 2 {
			if _, err := c.Stream(context.Background(), m, Request{User: []Part{{Text: "x"}}, MaxTokens: 1500}, func(string) {}); err != nil {
				t.Fatalf("%s: %v", tc.name, err)
			}
		}
		if fmt.Sprint(sent) != fmt.Sprint(tc.want) {
			t.Errorf("%s: caps sent %v, want %v", tc.name, sent, tc.want)
		}
		if got := c.Refused(m); !slices.Equal(got, []string{"max_tokens"}) {
			t.Errorf("%s: Refused %v, want max_tokens", tc.name, got)
		}
	}
}

// quickRetries shortens the waits between retries for a test.
func quickRetries(t *testing.T, waits []time.Duration, most time.Duration) {
	t.Helper()
	w, m := retryWaits, maxRetryWait
	retryWaits, maxRetryWait = waits, most
	t.Cleanup(func() { retryWaits, maxRetryWait = w, m })
}

// A provider that says "not now" before any content is asked again, twice
// at most; once content arrived, never.
func TestStreamRetriesNotNowBeforeContent(t *testing.T) {
	for _, tc := range []struct {
		name  string
		busy  int // requests answered "not now" before one answers
		after bool
		calls int32
		want  error
	}{
		{"busy twice", 2, false, 3, nil},
		{"busy throughout", 9, false, 3, ErrUnreachable},
		{"after content", 9, true, 1, ErrUnreachable},
	} {
		var calls atomic.Int32
		m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
			switch n := calls.Add(1); {
			case int(n) > tc.busy:
				writeSSE(w, content("ok"), "[DONE]")
			case tc.after:
				writeSSE(w, content("a"), `{"error":{"code":502,"message":"upstream down"}}`)
			case n == 1:
				http.Error(w, "busy", http.StatusServiceUnavailable)
			default:
				writeSSE(w, `{"error":{"code":429,"message":"slow down"}}`)
			}
		})
		_, _, err := run(t, m)
		if calls.Load() != tc.calls || !errors.Is(err, tc.want) {
			t.Errorf("%s: %d calls, err %v; want %d, %v", tc.name, calls.Load(), err, tc.calls, tc.want)
		}
	}
}

// Retry-After sets the wait, in seconds or as an HTTP date, capped.
func TestStreamHonorsRetryAfter(t *testing.T) {
	quickRetries(t, []time.Duration{time.Hour}, 50*time.Millisecond)
	var calls atomic.Int32
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) == 1 {
			w.Header().Set("Retry-After", "120")
			http.Error(w, "busy", http.StatusTooManyRequests)
			return
		}
		writeSSE(w, content("ok"), "[DONE]")
	})
	start := time.Now()
	if out, _, err := run(t, m); err != nil || out != "ok" || time.Since(start) < 50*time.Millisecond {
		t.Fatalf("got %q %v after %v", out, err, time.Since(start))
	}
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	for h, want := range map[string]time.Duration{
		"3": 3 * time.Second, "Mon, 07 Dec 2026 12:00:10 GMT": 10 * time.Second,
		"Mon, 07 Dec 2026 11:00:00 GMT": 0, "soon": 0, "": 0,
	} {
		if got := retryAfter(h, now); got != want {
			t.Errorf("Retry-After %q: %v, want %v", h, got, want)
		}
	}
}

// A wait ends with the caller's context.
func TestStreamRetryWaitEndsWithTheContext(t *testing.T) {
	quickRetries(t, []time.Duration{time.Hour}, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		cancel()
		http.Error(w, "busy", http.StatusServiceUnavailable)
	})
	if _, err := NewClient().Stream(ctx, m, hello, func(string) {}); !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v, want canceled", err)
	}
}

// Without its token cap a model may loop; a stream repeating one line
// runawayLines times in a row ends as cut. With the cap the provider ends it.
func TestStreamCutsARunawayWithoutTheCap(t *testing.T) {
	loop := []string{content("Title: Soup\n")}
	for range runawayLines {
		loop = append(loop, content("- 1 egg\n"))
	}
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) { writeSSE(w, append(loop, "[DONE]")...) })
	req := Request{User: []Part{{Text: "x"}}, MaxTokens: 1500}
	for _, omit := range []bool{false, true} {
		c := NewClient()
		if omit {
			c.omit(m, "max_tokens")
			c.omit(m, "max_completion_tokens")
		}
		out, err := c.Stream(context.Background(), m, req, func(string) {})
		if omit != errors.Is(err, ErrCut) || !strings.HasPrefix(out, "Title: Soup\n- 1 egg\n") {
			t.Errorf("cap dropped %v: err %v, %d bytes", omit, err, len(out))
		}
	}
}

// Every answer is bounded by its input, whether or not the provider got or
// honored max_tokens: a short own text that runs on ends as too long long
// before a long page's answer would (qwen3-vl:8b-instruct ran 1016 s).
func TestStreamBoundsTheAnswerByItsInput(t *testing.T) {
	var lines []string
	for i := range 400 { // 400 distinct lines, about 10 KB, no loop to spot
		lines = append(lines, content(fmt.Sprintf("Schritt %d: weiter rühren.\n", i)))
	}
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) { writeSSE(w, append(lines, "[DONE]")...) })
	for _, tc := range []struct {
		input string
		err   error
	}{
		{"Bratkartoffeln\n500 g Kartoffeln", ErrTooLong},
		{strings.Repeat("Kartoffeln ", 400), nil},
	} {
		_, err := NewClient().Stream(context.Background(), m, Request{User: []Part{{Text: tc.input}}, Reason: true}, func(string) {})
		if !errors.Is(err, tc.err) {
			t.Errorf("%d input bytes: err %v, want %v", len(tc.input), err, tc.err)
		}
	}
}

// Reasoning deltas never reach the answer, but their size is bounded too
// (thinkFactor): a model looping in thought ends as too long instead of
// holding its slot for streamTimeout. Thought within the bound passes.
func TestStreamBoundsTheReasoning(t *testing.T) {
	bound := thinkFactor * 4 * answerTokens(hello.User)
	for _, tc := range []struct {
		field  string
		chunks int
		err    error
	}{
		{"reasoning", bound/4000 - 2, nil},
		{"reasoning", bound/4000 + 1, ErrTooLong},
		{"reasoning_content", bound/4000 + 1, ErrTooLong},
	} {
		thought, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{tc.field: strings.Repeat("hmm ", 1000)}}}})
		payloads := slices.Repeat([]string{string(thought)}, tc.chunks)
		m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
			writeSSE(w, append(payloads, content("ok"), "[DONE]")...)
		})
		out, _, err := run(t, m)
		if !errors.Is(err, tc.err) || err == nil && out != "ok" {
			t.Errorf("%s, %d chunks of 4 KB: %q %v, want %v", tc.field, tc.chunks, out, err, tc.err)
		}
	}
}

// A connection that fails before any content (refused at dial, closed
// before the response) is asked again like a "not now", twice at most;
// once content arrived, or for the owner's test, never.
func TestStreamRetriesAFailedConnection(t *testing.T) {
	for _, tc := range []struct {
		name  string
		drop  int // requests whose connection closes before one answers
		after bool
		once  bool
		calls int32
		want  error
	}{
		{"closed twice", 2, false, false, 3, nil},
		{"closed throughout", 9, false, false, 3, ErrUnreachable},
		{"after content", 9, true, false, 1, ErrUnreachable},
		{"the owner's test", 9, false, true, 1, ErrUnreachable},
	} {
		var calls atomic.Int32
		m := fake(t, func(w http.ResponseWriter, _ *http.Request) {
			if int(calls.Add(1)) > tc.drop {
				writeSSE(w, content("ok"), "[DONE]")
				return
			}
			if tc.after {
				writeSSE(w, content("a"))
			}
			conn, _, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			_ = conn.Close()
		})
		req := hello
		req.once = tc.once
		_, err := NewClient().Stream(context.Background(), m, req, func(string) {})
		if calls.Load() != tc.calls || !errors.Is(err, tc.want) {
			t.Errorf("%s: %d calls, err %v; want %d, %v", tc.name, calls.Load(), err, tc.calls, tc.want)
		}
	}

	// Nothing listens: each try is refused at dial, so the waits pass.
	quickRetries(t, []time.Duration{20 * time.Millisecond, 20 * time.Millisecond}, time.Second)
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	start := time.Now()
	_, err := NewClient().Stream(context.Background(), Model{BaseURL: srv.URL, ModelID: "m"}, hello, func(string) {})
	if !errors.Is(err, syscall.ECONNREFUSED) || time.Since(start) < 40*time.Millisecond {
		t.Errorf("refused dial: err %v after %v, want ECONNREFUSED after both waits", err, time.Since(start))
	}
}
