package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipe"
)

const secret = "sk-trace-secret-4711"

// traced runs req through a client tracing to a new folder and returns
// that folder's one trace.
func traced(t *testing.T, req Request) string {
	t.Helper()
	var auth string
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		writeSSE(w, content("```recipe\nTitle: Soup\n```"), "[DONE]")
	})
	m.Key = secret
	m.BaseURL += "/v1?api-key=" + secret
	dir := t.TempDir()
	c := NewClient()
	c.TraceTo(dir, "1.2.3")
	if _, err := c.Stream(context.Background(), m, req, func(string) {}); err != nil {
		t.Fatal(err)
	}
	c.traceWG.Wait()
	if auth != "Bearer "+secret {
		t.Fatalf("the provider got Authorization %q, want the key", auth)
	}
	folders, _ := os.ReadDir(dir)
	if len(folders) != 1 {
		t.Fatalf("%d trace folders, want 1", len(folders))
	}
	return filepath.Join(dir, folders[0].Name())
}

// A trace holds the request as sent and the answer, never the key, the
// Authorization header or the base URL's query.
func TestTraceKeepsTheRequestNeverTheKey(t *testing.T) {
	photo := []byte("\x89PNG\r\n\x1a\n photo bytes")
	req := ScanRequest(Input{Mode: ModePhoto, Locale: "en", Photos: []Photo{{Data: photo, MIME: "image/png"}}})
	folder := traced(t, req)
	if !strings.Contains(filepath.Base(folder), "-scan-") {
		t.Errorf("folder %s does not name the task", folder)
	}
	entries, _ := os.ReadDir(folder)
	var names []string
	for _, e := range entries {
		b, _ := os.ReadFile(filepath.Join(folder, e.Name()))
		for _, bad := range []string{secret, "Authorization", "Bearer", "api-key"} {
			if bytes.Contains(b, []byte(bad)) {
				t.Errorf("%s holds %q", e.Name(), bad)
			}
		}
		names = append(names, e.Name())
	}
	want := []string{"answer.txt", "max_tokens.txt", "photo-1.png", "reason.txt", "request.json", "system.txt", "trace.json", "user.txt"}
	if !slices.Equal(names, want) {
		t.Fatalf("files %v, want %v", names, want)
	}
	if b, _ := os.ReadFile(filepath.Join(folder, "answer.txt")); string(b) != "```recipe\nTitle: Soup\n```" {
		t.Errorf("answer.txt %q", b)
	}
	var body chatRequest
	b, _ := os.ReadFile(filepath.Join(folder, "request.json"))
	if err := json.Unmarshal(b, &body); err != nil || body.Model != "m" || !strings.Contains(string(b), `"url": "photo-1.png"`) {
		t.Errorf("request.json %s (%v)", b, err)
	}
	var tf traceFile
	b, _ = os.ReadFile(filepath.Join(folder, "trace.json"))
	sum := sha256.Sum256([]byte(req.System))
	if err := json.Unmarshal(b, &tf); err != nil || tf.End != "done" || tf.Task != "scan" || !strings.HasPrefix(tf.Host, "127.0.0.1:") ||
		tf.Version != "1.2.3" || tf.System != hex.EncodeToString(sum[:])[:12] {
		t.Errorf("trace.json %s (%v)", b, err)
	}
	task, in, err := ReadTrace(folder)
	if err != nil || task != "scan" || len(in.Photos) != 1 || !bytes.Equal(in.Photos[0].Data, photo) {
		t.Fatalf("ReadTrace = %q, %+v, %v", task, in, err)
	}
}

// A refine's trace builds the same request again, recipe, note and a
// page's hints schema included, and request.json sends that schema.
func TestTraceRebuildsARefine(t *testing.T) {
	sent := recipe.Input{Title: "Suppe", Servings: 2, Steps: []recipe.Step{{Text: "Kochen."}}}
	for name, in := range map[string]Input{
		"note": {Mode: ModeText, Locale: "de", Refine: &RefineInput{Lang: "de", Note: "vegetarisch", Recipe: sent}},
		"page": {Mode: ModePhoto, Locale: "de", Photos: []Photo{{Data: []byte("\xff\xd8\xff page"), MIME: "image/jpeg"}},
			Refine: &RefineInput{Lang: "de", Recipe: sent}},
	} {
		t.Run(name, func(t *testing.T) {
			folder := traced(t, RefineRequest(in))
			task, back, err := ReadTrace(folder)
			if err != nil || task != "refine" {
				t.Fatalf("ReadTrace = %q, %v", task, err)
			}
			a, b := RefineRequest(in), RefineRequest(back)
			sa, _ := json.Marshal(a.Schema)
			sb, _ := json.Marshal(b.Schema)
			if a.System != b.System || fmt.Sprint(a.User) != fmt.Sprint(b.User) || !bytes.Equal(sa, sb) {
				t.Errorf("rebuilt request differs:\n%+v\n%+v", a, b)
			}
			body, _ := os.ReadFile(filepath.Join(folder, "request.json"))
			if !strings.Contains(string(body), `"changes"`) {
				t.Error("request.json sends no schema")
			}
		})
	}
}

// request.json is the body as sent and trace.json names what it left out,
// even when a refusal on another request changes what the model's next
// request leaves out before the trace is written.
func TestTraceKeepsTheBodyAsSent(t *testing.T) {
	var c *Client
	var sent map[string]any
	m := fake(t, func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&sent)
		c.omit(Model{BaseURL: "http://" + r.Host, ModelID: "m"}, "temperature")
		writeSSE(w, content("ok"), "[DONE]")
	})
	dir := t.TempDir()
	c = NewClient()
	c.TraceTo(dir, "1.2.3")
	c.omit(m, "max_tokens")
	if _, err := c.Stream(context.Background(), m, ListRequest("en", "milk"), func(string) {}); err != nil {
		t.Fatal(err)
	}
	c.traceWG.Wait()
	folders, _ := os.ReadDir(dir)
	if len(folders) != 1 {
		t.Fatalf("%d trace folders, want 1", len(folders))
	}
	var traced map[string]any
	b, _ := os.ReadFile(filepath.Join(dir, folders[0].Name(), "request.json"))
	if err := json.Unmarshal(b, &traced); err != nil || sent["temperature"] == nil || fmt.Sprint(traced) != fmt.Sprint(sent) {
		t.Errorf("request.json %v (%v), sent %v", traced, err, sent)
	}
	var tf traceFile
	b, _ = os.ReadFile(filepath.Join(dir, folders[0].Name(), "trace.json"))
	if err := json.Unmarshal(b, &tf); err != nil || !slices.Equal(tf.Dropped, []string{"max_tokens"}) {
		t.Errorf("trace.json dropped %v (%v), want the field left out before", tf.Dropped, err)
	}
}

// Without TraceTo nothing is written, and the connection test's request
// carries no trace input, so it writes none either.
func TestTraceOffWritesNothing(t *testing.T) {
	m := fake(t, func(w http.ResponseWriter, _ *http.Request) { writeSSE(w, content("ok"), "[DONE]") })
	t.Chdir(t.TempDir())
	off := NewClient()
	if _, err := off.Stream(context.Background(), m, ListRequest("en", "milk"), func(string) {}); err != nil {
		t.Fatal(err)
	}
	off.traceWG.Wait()
	dir := t.TempDir()
	on := NewClient()
	on.TraceTo(dir, "1.2.3")
	if _, err := on.Stream(context.Background(), m, hello, func(string) {}); err != nil {
		t.Fatal(err)
	}
	on.traceWG.Wait()
	for _, d := range []string{".", dir} {
		if entries, _ := os.ReadDir(d); len(entries) > 0 {
			t.Errorf("%s holds %v", d, entries)
		}
	}
}

// Writing a trace keeps the newest keepTraces folders.
func TestTracePrunesTheOldest(t *testing.T) {
	dir := t.TempDir()
	for i := range keepTraces {
		if err := os.Mkdir(filepath.Join(dir, fmt.Sprintf("20000101-000000.%03d-scan-old", i)), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	folder, err := Trace{Request: ListRequest("en", "milk"), Answer: "x"}.Write(dir)
	if err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != keepTraces || entries[0].Name() != "20000101-000000.001-scan-old" || entries[len(entries)-1].Name() != filepath.Base(folder) {
		t.Fatalf("after a write: %v", entries)
	}
}

// A dumped request keeps what shapes the answer beside the prompt: its
// schema and its token cap; a PNG page keeps its type in its file name,
// and a trace reads it back.
func TestWriteRequestKeepsSchemaCapAndPNG(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n page")
	in := Input{Mode: ModePhoto, Locale: "de", Photos: []Photo{{Data: png, MIME: "image/png"}},
		Refine: &RefineInput{Lang: "de", Recipe: recipe.Input{Title: "Suppe", Steps: []recipe.Step{{Text: "Kochen."}}}}}
	req := RefineRequest(in)
	folder := traced(t, req)
	schema, err := os.ReadFile(filepath.Join(folder, "schema.json"))
	if err != nil || !strings.Contains(string(schema), `"changes"`) {
		t.Errorf("schema.json %s (%v)", schema, err)
	}
	if b, _ := os.ReadFile(filepath.Join(folder, "max_tokens.txt")); string(b) != fmt.Sprintf("%d\n", req.MaxTokens) || req.MaxTokens == 0 {
		t.Errorf("max_tokens.txt %q, want %d", b, req.MaxTokens)
	}
	if b, _ := os.ReadFile(filepath.Join(folder, "photo-1.png")); !bytes.Equal(b, png) {
		t.Error("the PNG page is not photo-1.png")
	}
	if body, _ := os.ReadFile(filepath.Join(folder, "request.json")); !strings.Contains(string(body), `"url": "photo-1.png"`) {
		t.Errorf("request.json names the page otherwise: %s", body)
	}
	if _, back, err := ReadTrace(folder); err != nil || len(back.Photos) != 1 || !bytes.Equal(back.Photos[0].Data, png) {
		t.Errorf("ReadTrace lost the PNG page: %+v, %v", back.Photos, err)
	}
}
