package ai

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// keepTraces is how many trace folders TraceTo keeps, the newest.
const keepTraces = 20

// traceInput is what a trace keeps of a run's input, so cmd/aieval can
// build the request again: never the Model, which holds the key.
type traceInput struct {
	Task   string       `json:"task"` // scan, own, refine or list
	Mode   Mode         `json:"mode"`
	Locale string       `json:"locale"`
	Text   string       `json:"text,omitempty"`
	Refine *RefineInput `json:"refine,omitempty"`
	Keep   bool         `json:"keepLanguage,omitempty"`
}

// traceOf is the trace input of a scan, an own text or a refine.
func traceOf(in Input) *traceInput {
	task := "scan"
	switch {
	case in.Refine != nil:
		task = "refine"
	case ownText(in) != "":
		task = "own"
	}
	return &traceInput{Task: task, Mode: in.Mode, Locale: in.Locale, Text: in.Text, Refine: in.Refine, Keep: in.KeepLanguage}
}

// traceFile is trace.json: the input, the model's address without its
// path, how the answer ended, and what asked it.
type traceFile struct {
	traceInput
	Version string `json:"version"` // Rezepte's build
	// System is the system prompt's short SHA-256, so traces of one prompt
	// group together.
	System      string   `json:"system"`
	Dropped     []string `json:"dropped,omitempty"` // optional fields left out, refused before
	Host        string   `json:"host"`
	End         string   `json:"end"`
	Status      int      `json:"status,omitempty"`
	FirstByteMS int64    `json:"firstByteMs"`
	TotalMS     int64    `json:"totalMs"`
}

// TraceTo makes c write every traced request (Request.trace) and its
// answer to a folder of its own in dir, keeping the newest keepTraces, and
// name version, Rezepte's build, in each. "" writes none.
func (c *Client) TraceTo(dir, version string) { c.traces, c.version = dir, version }

// Trace is one finished request to the model, as a trace folder holds it.
type Trace struct {
	Model     Model
	Request   Request
	Answer    string
	Err       error
	FirstByte time.Duration
	Total     time.Duration
	skip      map[string]bool // the optional fields the last request left out
	version   string          // Rezepte's build
}

// Write writes t to a new folder in dir, <time>-<task>-<id>, in the
// layout of aieval --dump and --answers plus request.json (the body as
// sent, photos by file name) and trace.json, then removes all but the
// newest keepTraces folders. It returns the folder.
func (t Trace) Write(dir string) (string, error) {
	ti := t.Request.trace
	if ti == nil {
		return "", errors.New("trace: the request has no trace input")
	}
	folder := filepath.Join(dir, time.Now().UTC().Format("20060102-150405.000")+"-"+ti.Task+"-"+strings.ToLower(rand.Text()[:6]))
	if err := t.writeTo(folder); err != nil {
		return "", err
	}
	return folder, pruneTraces(dir)
}

// writeTo writes t's files to folder.
func (t Trace) writeTo(folder string) error {
	if err := WriteRequest(folder, t.Request); err != nil {
		return err
	}
	body := chatBody(t.Model, t.Request, t.skip)
	var mimes []string // each photo's type, in the order the body sends them
	for _, p := range t.Request.User {
		if p.Image != nil {
			mimes = append(mimes, p.MIME)
		}
	}
	n := 0
	for _, msg := range body.Messages {
		parts, _ := msg.Content.([]contentPart)
		for _, p := range parts {
			if p.ImageURL != nil {
				n++
				p.ImageURL.URL = photoFile(n, mimes[n-1])
			}
		}
	}
	var dropped []string
	for _, f := range rungs {
		if t.skip[f] {
			dropped = append(dropped, f)
		}
	}
	host := ""
	if u, err := url.Parse(t.Model.BaseURL); err == nil {
		host = u.Host // never the user info or the query, either may hold a secret
	}
	tf := traceFile{traceInput: *t.Request.trace, Version: t.version, System: PromptSHA(t.Request.System), Dropped: dropped, Host: host, End: traceEnd(t.Err), Status: providerStatus(t.Err),
		FirstByteMS: t.FirstByte.Milliseconds(), TotalMS: t.Total.Milliseconds()}
	files := map[string]any{"request.json": body, "trace.json": tf}
	for name, v := range files {
		b, err := json.MarshalIndent(v, "", "  ")
		if err != nil {
			return fmt.Errorf("trace: %w", err)
		}
		if err := os.WriteFile(filepath.Join(folder, name), b, 0o600); err != nil {
			return fmt.Errorf("trace: %w", err)
		}
	}
	if err := os.WriteFile(filepath.Join(folder, "answer.txt"), []byte(t.Answer), 0o600); err != nil {
		return fmt.Errorf("trace: %w", err)
	}
	return nil
}

// PromptSHA is system's short SHA-256: what a trace and an aieval baseline
// name a system prompt by.
func PromptSHA(system string) string {
	sum := sha256.Sum256([]byte(system))
	return hex.EncodeToString(sum[:])[:12]
}

// pruneTraces removes all but the newest keepTraces folders in dir: their
// names begin with the time, so the newest sort last.
func pruneTraces(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("trace: %w", err)
	}
	var folders []string
	for _, e := range entries {
		if e.IsDir() {
			folders = append(folders, e.Name())
		}
	}
	for _, f := range folders[:max(0, len(folders)-keepTraces)] {
		if err := os.RemoveAll(filepath.Join(dir, f)); err != nil {
			return fmt.Errorf("trace: %w", err)
		}
	}
	return nil
}

// traceEnd is how an answer ended, as trace.json names it.
func traceEnd(err error) string {
	for _, e := range []struct {
		err  error
		name string
	}{{ErrCut, "cut"}, {ErrEmpty, "empty"}, {ErrTooLong, "too-long"}, {ErrRefused, "refused"}, {ErrTimeout, "timeout"}, {ErrUnreachable, "unreachable"}} {
		if errors.Is(err, e.err) {
			return e.name
		}
	}
	if err != nil {
		return "canceled"
	}
	return "done"
}

// WriteRequest writes req to dir as aieval --dump does: system.txt,
// user.txt (the user turn's texts in order, "[photo N]" where photo N
// goes, photo-N.png for a PNG, photo-N.jpg for the rest), reason.txt
// (whether the model may reason), max_tokens.txt (the answer's cap, 0 for
// none) and schema.json (the answer's JSON schema, when it has one).
func WriteRequest(dir string, req Request) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("write request: %w", err)
	}
	files := map[string][]byte{"system.txt": []byte(req.System), "reason.txt": []byte(strconv.FormatBool(req.Reason) + "\n"),
		"max_tokens.txt": []byte(strconv.Itoa(req.MaxTokens) + "\n")}
	if req.Schema != nil {
		b, err := json.MarshalIndent(req.Schema, "", "  ")
		if err != nil {
			return fmt.Errorf("write request: %w", err)
		}
		files["schema.json"] = b
	}
	var user []string
	n := 0
	for _, p := range req.User {
		if p.Image == nil {
			user = append(user, p.Text)
			continue
		}
		n++
		files[photoFile(n, p.MIME)] = p.Image
		user = append(user, fmt.Sprintf("[photo %d]", n))
	}
	files["user.txt"] = []byte(strings.Join(user, "\n\n"))
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), body, 0o600); err != nil {
			return fmt.Errorf("write request: %w", err)
		}
	}
	return nil
}

// photoFile is the nth photo's file in a request folder: photo-N.png for
// a PNG, photo-N.jpg for the rest.
func photoFile(n int, mime string) string {
	if mime == "image/png" {
		return fmt.Sprintf("photo-%d.png", n)
	}
	return fmt.Sprintf("photo-%d.jpg", n)
}

// ReadTrace reads a trace folder's task and input, its photos from the
// photo-N.jpg and photo-N.png files; the caller sets the model.
func ReadTrace(dir string) (string, Input, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "trace.json"))
	if err != nil {
		return "", Input{}, fmt.Errorf("read trace: %w", err)
	}
	var t traceFile
	if err := json.Unmarshal(raw, &t); err != nil {
		return "", Input{}, fmt.Errorf("read trace: %w", err)
	}
	in := Input{Mode: t.Mode, Locale: t.Locale, Text: t.Text, Refine: t.Refine, KeepLanguage: t.Keep}
	for n := 1; ; n++ {
		b, err := os.ReadFile(filepath.Join(dir, photoFile(n, "image/jpeg")))
		if errors.Is(err, fs.ErrNotExist) {
			b, err = os.ReadFile(filepath.Join(dir, photoFile(n, "image/png")))
		}
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil {
			return "", Input{}, fmt.Errorf("read trace: %w", err)
		}
		in.Photos = append(in.Photos, Photo{Data: b, MIME: http.DetectContentType(b)})
	}
	if t.Task == "scan" && in.Mode == ModeText {
		// Recognized text: its photos were never sent, but they make the
		// text pages rather than a member's own text (ScanRequest).
		in.Photos = []Photo{{}}
	}
	return t.Task, in, nil
}

// trace writes the trace of req and its answer in the background, never
// failing or slowing the request: an error is only logged.
func (c *Client) trace(t Trace) {
	t.version = c.version
	c.traceWG.Go(func() {
		c.traceMu.Lock()
		defer c.traceMu.Unlock()
		if _, err := t.Write(c.traces); err != nil {
			slog.Warn("ai: trace not written", "err", err)
		}
	})
}
