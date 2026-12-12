package ai_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/config"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/httpserver"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/user"
)

const scansPath = "/api/v1/recipe-drafts/scans"

var (
	pngPage  = append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{1}, 64)...)
	jpegPage = append([]byte("\xff\xd8\xff\xe0"), bytes.Repeat([]byte{2}, 64)...)
)

// chatSeen is a request the fake model got.
type chatSeen struct {
	ctx    context.Context
	system string
	user   []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		ImageURL *struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
}

type scanEnv struct {
	url      string
	settings *ai.SettingsService
	jobs     *ai.Jobs
	run      ai.RunFunc // the jobs' run, to call directly
	ann, bob *http.Cookie
	annID    string
	token    string
	model    *httptest.Server
	seen     chan chatSeen
	dones    chan ai.ScanJob
	answer   func(w http.ResponseWriter, r *http.Request)
	lists    *shopping.Service
}

// newScanEnv serves the scan operations over a real server, with members
// ann and bob and a fake model that answers through env.answer.
func newScanEnv(t *testing.T) *scanEnv {
	t.Helper()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	sessions := auth.NewService(conn, users)
	tokens := auth.NewTokenService(conn, users)
	e := &scanEnv{seen: make(chan chatSeen, 8), dones: make(chan ai.ScanJob, 8)}
	for _, name := range []string{"ann", "bob"} {
		u, err := users.Create(ctx, user.CreateParams{Username: name, Password: "pw", Role: user.RoleUser})
		if err != nil {
			t.Fatal(err)
		}
		sess, err := sessions.StartSession(ctx, u)
		if err != nil {
			t.Fatal(err)
		}
		c := &http.Cookie{Name: auth.CookieName, Value: sess.Token}
		if name == "ann" {
			e.ann, e.annID = c, u.ID
			if e.token, _, err = tokens.Create(ctx, u.ID, "r", []string{auth.ScopeRecipesWrite}, nil); err != nil {
				t.Fatal(err)
			}
		} else {
			e.bob = c
		}
	}
	e.model = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		s := chatSeen{ctx: r.Context()}
		for _, m := range body.Messages {
			switch m.Role {
			case "user":
				_ = json.Unmarshal(m.Content, &s.user)
			case "system":
				_ = json.Unmarshal(m.Content, &s.system)
			}
		}
		e.seen <- s
		e.answer(w, r)
	}))
	t.Cleanup(e.model.Close)

	cfg, _ := config.LoadFrom(map[string]string{})
	srv := httpserver.New(cfg, slog.New(slog.DiscardHandler), fstest.MapFS{}, httpserver.Options{
		APIMiddleware:   auth.Middleware(sessions, tokens, false),
		SecuritySchemes: auth.SecuritySchemes(),
	})
	recipes := recipe.NewService(conn, t.TempDir())
	imports := recipeimport.NewService(recipes, "test", func(netip.Addr) bool { return true })
	jctx, cancel := context.WithCancel(ctx)
	e.run = ai.NewRun(ai.NewClient(), imports)
	e.jobs = ai.NewJobs(jctx, e.run)
	e.jobs.OnDone(func(_ string, j ai.ScanJob) { e.dones <- j })
	e.jobs.SetPushAfter(func(push func()) { push() })
	e.settings = ai.NewSettings(sqlc.New(conn))
	images := image.NewService(conn, t.TempDir())
	ai.RegisterScans(srv.API(), e.jobs, e.settings, images)
	ai.RegisterRefine(srv.API(), e.jobs, e.settings, images)
	recipe.Register(srv.API(), recipes)
	e.lists = shopping.NewService(conn)
	ai.RegisterListWrites(srv.API(), e.jobs, e.settings, ai.NewClient(), e.lists)
	server := httptest.NewServer(srv.Handler())
	e.url = server.URL
	t.Cleanup(func() { e.jobs.Close(); server.Close(); cancel(); e.jobs.Wait() })
	return e
}

func (e *scanEnv) useModels(t *testing.T, kinds ...ai.Kind) {
	t.Helper()
	for _, k := range kinds {
		if err := e.settings.Save(context.Background(), k, ai.Model{BaseURL: e.model.URL, ModelID: "m"}, nil, ""); err != nil {
			t.Fatal(err)
		}
	}
}

// streamAnswer answers text in chunks of 40 bytes.
func streamAnswer(text string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for len(text) > 0 {
			n := min(40, len(text))
			b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": text[:n]}}}})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			text = text[n:]
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}
}

// blockingAnswer answers nothing until release closes or the request ends.
func blockingAnswer(release <-chan struct{}, text string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
			streamAnswer(text)(w, r)
		case <-r.Context().Done():
		}
	}
}

func fixture(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile("../recipeimport/testdata/ai-answers/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func (e *scanEnv) do(t *testing.T, method, path string, body io.Reader, contentType string, c *http.Cookie, bearer string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, e.url+path, body)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "localhost:8060"
	req.Header.Set("Origin", "http://localhost:8060")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c != nil {
		req.AddCookie(c)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

// start posts a scan: regions, one per photo, or nil for none.
func (e *scanEnv) start(t *testing.T, c *http.Cookie, mode, text string, regions []string, photos ...[]byte) *http.Response {
	t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	_ = mw.WriteField("mode", mode)
	_ = mw.WriteField("text", text)
	for i, p := range photos {
		fw, _ := mw.CreateFormFile("photo", fmt.Sprintf("p%d", i))
		_, _ = fw.Write(p)
	}
	for _, r := range regions {
		_ = mw.WriteField("region", r)
	}
	_ = mw.Close()
	return e.do(t, http.MethodPost, scansPath, &b, mw.FormDataContentType(), c, "")
}

func (e *scanEnv) started(t *testing.T, c *http.Cookie, mode, text string, regions []string, photos ...[]byte) string {
	t.Helper()
	resp := e.start(t, c, mode, text, regions, photos...)
	if resp.StatusCode != http.StatusAccepted {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("start status %d: %s", resp.StatusCode, b)
	}
	var out struct{ ID string }
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out.ID
}

type sse struct{ event, data string }

// events reads the stream's frames until it ends.
func events(resp *http.Response) <-chan sse {
	out := make(chan sse, 256)
	go func() {
		defer close(out)
		sc := bufio.NewScanner(resp.Body)
		var f sse
		for sc.Scan() {
			l := sc.Text()
			switch {
			case l == "":
				out <- f
				f = sse{}
			case strings.HasPrefix(l, ":"):
				f.event = "ping"
			case strings.HasPrefix(l, "event: "):
				f.event = l[len("event: "):]
			case strings.HasPrefix(l, "data: "):
				f.data = l[len("data: "):]
			}
		}
	}()
	return out
}

func (e *scanEnv) watch(t *testing.T, id string) <-chan sse {
	t.Helper()
	resp := e.do(t, http.MethodGet, scansPath+"/"+id+"/events", nil, "", e.ann, "")
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("watch status %d, type %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	return events(resp)
}

// final drains frames up to the final one and returns it.
func final(t *testing.T, frames <-chan sse) sse {
	t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case f, ok := <-frames:
			if !ok {
				t.Fatal("stream ended without a final event")
			}
			if f.event == "draft" || f.event == "error" {
				return f
			}
		case <-timeout:
			t.Fatal("no final event")
		}
	}
}

func wantReason(t *testing.T, resp *http.Response, status int, reason string) {
	t.Helper()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != status {
		t.Fatalf("status %d, want %d: %s", resp.StatusCode, status, b)
	}
	if reason == "" {
		return
	}
	var p struct {
		Errors []struct{ Code, Location string }
	}
	_ = json.Unmarshal(b, &p)
	if len(p.Errors) == 0 || p.Errors[0].Code+" "+p.Errors[0].Location != reason {
		t.Fatalf("errors %s, want %s", b, reason)
	}
}

// Text mode sends the text alone, whatever pages and frames come with it;
// the job keeps the pages, or, for a text alone, the text.
func TestScanTextMode(t *testing.T) {
	const text = "Lemon drizzle cake\n200 g butter"
	for name, tc := range map[string]struct {
		regions []string
		photos  [][]byte
	}{
		"with a page":        {nil, [][]byte{pngPage}},
		"with a framed page": {[]string{"0.1,0.1,0.5,0.5"}, [][]byte{jpegPage}},
		"alone":              {nil, nil},
	} {
		t.Run(name, func(t *testing.T) {
			e := newScanEnv(t)
			e.useModels(t, ai.KindText)
			e.answer = streamAnswer(fixture(t, "chatter.txt"))
			id := e.started(t, e.ann, "text", text, tc.regions, tc.photos...)
			if seen := <-e.seen; len(seen.user) != 1 || seen.user[0].Type != "text" || seen.user[0].Text != text {
				t.Errorf("user parts %+v, want the text alone", seen.user)
			}
			f := final(t, e.watch(t, id))
			var d struct {
				Recipe struct{ Title string }
				Cut    bool
			}
			if err := json.Unmarshal([]byte(f.data), &d); err != nil || f.event != "draft" {
				t.Fatalf("final %+v: %v", f, err)
			}
			if d.Recipe.Title != "Lemon drizzle cake" || d.Cut || !strings.Contains(f.data, `"duplicate":null`) {
				t.Errorf("draft %s", f.data)
			}
			<-e.dones
			resp := e.do(t, http.MethodGet, scansPath, nil, "", e.ann, "")
			var list []map[string]any
			_ = json.NewDecoder(resp.Body).Decode(&list)
			var wantText any
			if len(tc.photos) == 0 {
				wantText = text
			}
			if len(list) != 1 || list[0]["state"] != "done" || list[0]["mode"] != "text" || list[0]["title"] != "Lemon drizzle cake" ||
				list[0]["photos"] != float64(len(tc.photos)) || list[0]["reason"] != nil || list[0]["finishedAt"] == nil || list[0]["text"] != wantText {
				t.Errorf("list %v", list)
			}
			// The model it ran on, named as members see it: the ID without a name.
			if m, _ := list[0]["model"].(map[string]any); m["name"] != "m" || m["local"] != true {
				t.Errorf("model %v", list[0]["model"])
			}
			photo := e.do(t, http.MethodGet, scansPath+"/"+id+"/photos/0", nil, "", e.ann, "")
			want := http.StatusOK
			if len(tc.photos) == 0 {
				want = http.StatusNotFound
			}
			if photo.StatusCode != want {
				t.Errorf("photo 0: %d, want %d", photo.StatusCode, want)
			}
			wantReason(t, e.do(t, http.MethodPost, scansPath+"/"+id+"/seen", nil, "", e.ann, ""), 204, "")
		})
	}
}

// A text-mode scan holds the answer's numbers against the text it sent:
// the invented 250 g asks for a check. A photo sent no text to hold them
// against, so nothing is marked.
func TestScanMarksInventedNumbersInTextMode(t *testing.T) {
	const answer = "```\nRührkuchen\n\nZutaten\n250 g Mehl\n3 Eier\n\nZubereitung\n1. Backen.\n```"
	for mode, want := range map[string]string{"text": `"line":"250 g Mehl"`, "photo": `"review":[]`} {
		t.Run(mode, func(t *testing.T) {
			e := newScanEnv(t)
			e.useModels(t, ai.KindText, ai.KindImage)
			e.answer = streamAnswer(answer)
			id := e.started(t, e.ann, mode, "Mehl, drei Eier, backen", nil, pngPage)
			<-e.seen
			if f := final(t, e.watch(t, id)); !strings.Contains(f.data, want) {
				t.Errorf("draft %s, want %s", f.data, want)
			}
		})
	}
}

func TestScanPhotoModeNeedsPhotos(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindImage)
	wantReason(t, e.start(t, e.ann, "photo", "", nil), 422, "required body.photo")
}

// keepLanguage reaches the job: its prompt names no target language.
func TestScanKeepsLanguage(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	e.answer = streamAnswer(fixture(t, "truncated.txt"))
	for _, keep := range []string{"false", "true"} {
		var b bytes.Buffer
		mw := multipart.NewWriter(&b)
		_ = mw.WriteField("mode", "text")
		_ = mw.WriteField("text", "4 eggs")
		_ = mw.WriteField("keepLanguage", keep)
		_ = mw.Close()
		resp := e.do(t, http.MethodPost, scansPath, &b, mw.FormDataContentType(), e.ann, "")
		if resp.StatusCode != http.StatusAccepted {
			t.Fatalf("keepLanguage=%s: start status %d", keep, resp.StatusCode)
		}
		var out struct{ ID string }
		_ = json.NewDecoder(resp.Body).Decode(&out)
		system := (<-e.seen).system
		if kept := strings.Contains(system, "the language the source is written in"); kept != (keep == "true") || kept == strings.Contains(system, "Write everything in English") {
			t.Errorf("keepLanguage=%s: the prompt's language rule is wrong:\n%s", keep, system)
		}
		final(t, e.watch(t, out.ID))
		e.do(t, http.MethodDelete, scansPath+"/"+out.ID, nil, "", e.ann, "")
	}
}

// The device's unreadable flag reaches the draft's hints, so the hint
// shows wherever the draft is opened.
func TestScanUnreadable(t *testing.T) {
	for _, unreadable := range []bool{false, true} {
		e := newScanEnv(t)
		e.useModels(t, ai.KindText)
		e.answer = streamAnswer(fixture(t, "chatter.txt"))
		var b bytes.Buffer
		mw := multipart.NewWriter(&b)
		_ = mw.WriteField("mode", "text")
		_ = mw.WriteField("text", "Lemon drizzle cake\n200 g butter")
		_ = mw.WriteField("unreadable", strconv.FormatBool(unreadable))
		_ = mw.Close()
		resp := e.do(t, http.MethodPost, scansPath, &b, mw.FormDataContentType(), e.ann, "")
		var out struct{ ID string }
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || resp.StatusCode != http.StatusAccepted {
			t.Fatalf("start status %d: %v", resp.StatusCode, err)
		}
		<-e.seen
		f := final(t, e.watch(t, out.ID))
		if got := strings.Contains(f.data, `"unreadable"]`); f.event != "draft" || got != unreadable {
			t.Errorf("unreadable=%v: final %+v", unreadable, f)
		}
	}
}

func TestScanCutAnswerSaysCut(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	e.answer = streamAnswer(fixture(t, "truncated.txt"))
	id := e.started(t, e.ann, "text", "x", nil, pngPage)
	f := final(t, e.watch(t, id))
	if f.event != "draft" || !strings.Contains(f.data, `"cut":true`) {
		t.Fatalf("final %+v", f)
	}
}

func TestScanRefusals(t *testing.T) {
	e := newScanEnv(t)
	wantReason(t, e.start(t, e.ann, "text", "x", nil, pngPage), 422, "ai_off ")
	e.useModels(t, ai.KindText)
	big := append(append([]byte{}, pngPage...), make([]byte, 5<<20)...)
	for name, tc := range map[string]struct {
		mode, text string
		photos     [][]byte
		status     int
		reason     string
	}{
		"photo mode with only a text model": {"photo", "", [][]byte{pngPage}, 422, "ai_off "},
		"five photos":                       {"text", "x", [][]byte{pngPage, pngPage, pngPage, pngPage, pngPage}, 422, "too_many body.photo"},
		"empty text in text mode":           {"text", "", [][]byte{pngPage}, 422, "required body.text"},
		"blank text in text mode":           {"text", " \n\t ", [][]byte{pngPage}, 422, "required body.text"},
		"not an image":                      {"text", "x", [][]byte{[]byte("GIF89a not allowed")}, 422, "unsupported_type body.photo"},
		"unknown mode":                      {"video", "x", [][]byte{pngPage}, 422, "not_one_of form.mode"},
		"no mode":                           {"", "x", [][]byte{pngPage}, 422, "not_one_of body.mode"},
		"text too long":                     {"text", strings.Repeat("ä", 65537), [][]byte{pngPage}, 422, "too_long form.text"},
		"a 5 MiB photo":                     {"text", "x", [][]byte{big}, 413, "file_too_large body.photo"},
	} {
		t.Run(name, func(t *testing.T) {
			wantReason(t, e.start(t, e.ann, tc.mode, tc.text, nil, tc.photos...), tc.status, tc.reason)
		})
	}
	t.Run("a body over 17 MiB", func(t *testing.T) {
		huge := append(append([]byte{}, pngPage...), make([]byte, 18<<20)...)
		wantReason(t, e.start(t, e.ann, "text", "x", nil, huge), 413, "")
	})
	t.Run("a token", func(t *testing.T) {
		wantReason(t, e.do(t, http.MethodGet, scansPath, nil, "", nil, e.token), 403, "")
	})
	t.Run("nobody", func(t *testing.T) {
		wantReason(t, e.do(t, http.MethodGet, scansPath, nil, "", nil, ""), 401, "")
	})
}

func TestScanOfAnotherIsNotFound(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	id := e.started(t, e.ann, "text", "x", nil, pngPage)
	for _, op := range []struct{ method, path string }{
		{http.MethodGet, "/events"}, {http.MethodGet, "/photos/0"}, {http.MethodPost, "/seen"}, {http.MethodDelete, ""},
	} {
		wantReason(t, e.do(t, op.method, scansPath+"/"+id+op.path, nil, "", e.bob, ""), 404, "")
	}
	resp := e.do(t, http.MethodGet, scansPath, nil, "", e.bob, "")
	if b, _ := io.ReadAll(resp.Body); string(b) != "[]\n" && string(b) != "[]" {
		t.Errorf("bob's list %s", b)
	}
}

func TestScanFailures(t *testing.T) {
	for name, tc := range map[string]struct {
		answer func(http.ResponseWriter, *http.Request)
		reason string
	}{
		"no recipe":      {streamAnswer("hello"), "no-recipe-in-text"},
		"provider error": {providerAnswers(http.StatusForbidden), "refused"},
		// A rate limit or a provider down is worth a retry; its 500 is its
		// answer to this request.
		"provider busy":  {providerAnswers(http.StatusTooManyRequests), "unreachable"},
		"provider down":  {providerAnswers(http.StatusServiceUnavailable), "unreachable"},
		"provider fault": {providerAnswers(http.StatusInternalServerError), "refused"},
		"cut":            {cutAnswer("```recipe\nKuchen\n\nZutaten:\n- 200 g Mehl\n```\n"), ""},
		// Prose with numbers reads as steps; the format's heading is missing.
		"prose with a number": {streamAnswer("Leider kann ich das Foto nicht lesen.\n2 Seiten sind unscharf.\n1. Achte auf gutes Licht."), "no-recipe-in-text"},
		// A runaway repeats on a retry, never "no recipe"; an empty answer
		// says nothing about the pages.
		"runs away":                      {streamAnswer(strings.Repeat("Mehl ", 14000)), "too-long"},
		"empty":                          {streamAnswer(""), "empty"},
		"unfenced, the stream just ends": {endedAnswer("Kuchen\n\nZutaten\n200 g Mehl\n3 Äp"), ""},
		// A stream dropped before any text is cut, never "no recipe".
		"the stream drops before any text": {endedAnswer(""), "cut"},
	} {
		t.Run(name, func(t *testing.T) {
			e := newScanEnv(t)
			e.useModels(t, ai.KindText)
			e.answer = tc.answer
			id := e.started(t, e.ann, "text", "x", nil, pngPage)
			f := final(t, e.watch(t, id))
			if tc.reason == "" {
				// A cut answer is a draft to check, as an unclosed fence is.
				if f.event != "draft" || !strings.Contains(f.data, `"cut":true`) {
					t.Fatalf("final %+v, want a cut draft", f)
				}
				return
			}
			if f.event != "error" || f.data != `{"reason":"`+tc.reason+`"}` {
				t.Fatalf("final %+v, want %s", f, tc.reason)
			}
		})
	}
}

func providerAnswers(status int) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `{"error":{"message":"secret provider detail"}}`)
	}
}

// cutAnswer streams text and ends it with finish_reason "length", as a
// provider does at its token limit.
func cutAnswer(text string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": text}, "finish_reason": "length"}}})
		_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", b)
	}
}

// endedAnswer streams text and ends the body without [DONE] or a
// finish_reason, as a dropped connection does.
func endedAnswer(text string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": text}}}})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
	}
}

func TestScanPingsWhileTheModelIsSilent(t *testing.T) {
	defer ai.SetPingEvery(20 * time.Millisecond)()
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	e.answer = blockingAnswer(release, fixture(t, "clean.txt"))
	id := e.started(t, e.ann, "text", "x", nil, pngPage)
	frames := e.watch(t, id)
	if f := <-frames; f.event != "ping" {
		t.Fatalf("first frame %+v, want a ping", f)
	}
	close(release)
	if f := final(t, frames); f.event != "draft" {
		t.Fatalf("final %+v", f)
	}
}

// The browser drops a stream silent for its STALL_MS: the ping must come
// well within it.
func TestScanPingsWithinTheBrowsersStall(t *testing.T) {
	src, err := os.ReadFile("testdata/scan.ts")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`STALL_MS = ([\d_]+);`).FindSubmatch(src)
	if m == nil {
		t.Fatal("no STALL_MS in scan.ts")
	}
	ms, _ := strconv.Atoi(strings.ReplaceAll(string(m[1]), "_", ""))
	if stall := time.Duration(ms) * time.Millisecond; ai.PingEvery()*3 > stall {
		t.Fatalf("ping every %s against a stall of %s", ai.PingEvery(), stall)
	}
}

func TestScanRunsOnWithoutAWatcher(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	e.answer = blockingAnswer(release, fixture(t, "clean.txt"))
	id := e.started(t, e.ann, "text", "x", nil, pngPage)
	seen := <-e.seen
	resp := e.do(t, http.MethodGet, scansPath+"/"+id+"/events", nil, "", e.ann, "")
	_ = resp.Body.Close()
	if seen.ctx.Err() != nil {
		t.Fatal("closing the stream canceled the model request")
	}
	close(release)
	if j := <-e.dones; j.State != ai.StateDone {
		t.Fatalf("job %+v", j)
	}
	f := final(t, e.watch(t, id))
	if f.event != "draft" {
		t.Fatalf("a finished job answers %+v", f)
	}
}

func TestScanDeleteCancelsAndFrees(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	id := e.started(t, e.ann, "text", "x", nil, pngPage)
	seen := <-e.seen
	wantReason(t, e.start(t, e.ann, "text", "x", nil, pngPage), 429, "rate_limited ")
	wantReason(t, e.do(t, http.MethodDelete, scansPath+"/"+id, nil, "", e.ann, ""), 204, "")
	select {
	case <-seen.ctx.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("the model request runs on")
	}
	e.started(t, e.ann, "text", "x", nil, pngPage)
	wantReason(t, e.do(t, http.MethodGet, scansPath+"/"+id+"/events", nil, "", e.ann, ""), 404, "")
}

func TestScanRoomAndBusyBeforeAnyPage(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	room := func(c *http.Cookie) string {
		t.Helper()
		resp := e.do(t, http.MethodGet, scansPath+"/room", nil, "", c, "")
		defer func() { _ = resp.Body.Close() }()
		var r ai.ScanRoom
		if err := json.NewDecoder(resp.Body).Decode(&r); err != nil || resp.StatusCode != 200 {
			t.Fatalf("room %d %v", resp.StatusCode, err)
		}
		return fmt.Sprintf(`{"photo":%q,"text":%q}`, r.Photo, r.Text)
	}
	if r := room(e.ann); r != `{"photo":"free","text":"free"}` {
		t.Fatalf("idle room %s", r)
	}
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	e.started(t, e.ann, "text", "x", nil, pngPage)
	<-e.seen
	// Hers fills the text model, one at a time: her own for her, full for
	// bob. A photo scan goes to the other one.
	if r := room(e.ann); r != `{"photo":"free","text":"own"}` {
		t.Fatalf("ann's room while hers runs %s", r)
	}
	if r := room(e.bob); r != `{"photo":"free","text":"full"}` {
		t.Fatalf("bob's room %s", r)
	}
	// Busy answers before a page is read: this one is no photo at all.
	wantReason(t, e.start(t, e.ann, "text", "x", nil, []byte("not a photo")), 429, "rate_limited ")
}

func TestScanPhoto(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	id := e.started(t, e.ann, "text", "x", nil, jpegPage, pngPage)
	resp := e.do(t, http.MethodGet, scansPath+"/"+id+"/photos/0", nil, "", e.ann, "")
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || !bytes.Equal(b, jpegPage) || resp.Header.Get("Content-Type") != "image/jpeg" ||
		resp.Header.Get("X-Content-Type-Options") != "nosniff" || resp.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatalf("status %d, headers %v", resp.StatusCode, resp.Header)
	}
	wantReason(t, e.do(t, http.MethodGet, scansPath+"/"+id+"/photos/2", nil, "", e.ann, ""), 404, "")
}

// The model's answer as the card shows it while it is written: what the
// draft's parser reads in the complete lines so far. "0.5 Beutel Anis" is
// an ingredient in every preview, never a step "5 Beutel Anis", and the
// last preview is the draft.
func TestScanPreviewsReadCompleteLinesAsTheDraftDoes(t *testing.T) {
	const answer = "```\nOfenkürbis mit Anis\nKürbis aus dem Ofen.\n\nPortionen: 2\nTags: vegetarisch\n\n" +
		"Zutaten\nFür den Kürbis:\n1 Stück Hokkaido\n0.5 Beutel Anis\n2 EL Olivenöl\nFür die Soße:\n200 g Joghurt\n1 Zehe Knoblauch\nSalz, nach Geschmack\n\n" +
		"Zubereitung\n1. Ofen auf 200 Grad vorheizen.\n2. Kürbis würfeln, mit Öl und Anis mischen.\n3. 25 Minuten backen und mit Joghurt servieren.\n```\n"
	e := newScanEnv(t)
	// The run itself, not a watcher: a watcher gets only the latest preview
	// when several come before it wakes.
	e.answer = streamAnswer(answer)
	var previews []string
	out := e.run(context.Background(), ai.Input{Mode: ai.ModeText, Model: ai.Model{BaseURL: e.model.URL, ModelID: "m"}, Text: "x"},
		func(d any) {
			b, err := json.Marshal(d)
			if err != nil {
				t.Fatal(err)
			}
			previews = append(previews, string(b))
		})
	if out.Reason != "" {
		t.Fatalf("run failed: %s", out.Reason)
	}
	type draft struct {
		Recipe struct {
			Title            string
			IngredientGroups []struct {
				Name        *string
				Ingredients []struct {
					Quantity *float64
					Unit     *string
					Name     string
				}
			}
			Steps []struct{ Text string }
		}
	}
	var want draft
	if err := json.Unmarshal(out.Result, &want); err != nil {
		t.Fatalf("draft %s: %v", out.Result, err)
	}
	names, steps := map[string]bool{}, map[string]bool{}
	for _, g := range want.Recipe.IngredientGroups {
		for _, in := range g.Ingredients {
			names[in.Name] = true
		}
	}
	for _, s := range want.Recipe.Steps {
		steps[s.Text] = true
	}
	if len(names) != 6 || len(want.Recipe.IngredientGroups) != 2 || len(steps) != 3 {
		t.Fatalf("draft %s", out.Result)
	}
	// 40-byte pieces break lines: one preview per piece that completes a
	// line at most, each of whole lines only.
	if len(previews) < 5 || len(previews) > strings.Count(answer, "\n") {
		t.Fatalf("%d previews for %d lines", len(previews), strings.Count(answer, "\n"))
	}
	anis := false
	for _, raw := range previews {
		var p draft
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			t.Fatal(err)
		}
		for _, g := range p.Recipe.IngredientGroups {
			for _, in := range g.Ingredients {
				if !names[in.Name] {
					t.Errorf("preview ingredient %q is half a line or not the draft's", in.Name)
				}
				if in.Name == "Beutel Anis" { // "Beutel" is no unit of the table
					anis = anis || (in.Quantity != nil && *in.Quantity == 0.5)
				}
			}
		}
		for _, s := range p.Recipe.Steps {
			if !steps[s.Text] {
				t.Errorf("preview step %q is half a line or not the draft's", s.Text)
			}
		}
	}
	if !anis {
		t.Error("no preview has 0.5 Beutel Anis as an ingredient")
	}
	var last draft
	_ = json.Unmarshal([]byte(previews[len(previews)-1]), &last)
	if !reflect.DeepEqual(last.Recipe, want.Recipe) {
		t.Errorf("last preview %s\nwant the draft %s", previews[len(previews)-1], out.Result)
	}
}

// A link the model writes, a page's perhaps, reaches neither the draft nor
// a preview; the source's name does.
func TestScanTakesNoLinkFromTheAnswer(t *testing.T) {
	e := newScanEnv(t)
	e.answer = streamAnswer("```\nSuppe\nQuelle: Kochblog https://evil.example/r\n\nZutaten\n1 l Wasser\n\nZubereitung\n1. Kochen.\n```\n")
	var previews []string
	out := e.run(context.Background(), ai.Input{Mode: ai.ModeText, Model: ai.Model{BaseURL: e.model.URL, ModelID: "m"}, Text: "x"},
		func(d any) {
			b, _ := json.Marshal(d)
			previews = append(previews, string(b))
		})
	if out.Reason != "" || !strings.Contains(string(out.Result), `"sourceName":"Kochblog"`) {
		t.Fatalf("draft %s, %s", out.Result, out.Reason)
	}
	for _, p := range append(previews, string(out.Result)) {
		if strings.Contains(p, "evil.example") {
			t.Errorf("the model's link was taken: %s", p)
		}
	}
}
