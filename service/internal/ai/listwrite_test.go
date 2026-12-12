package ai_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

const ramble = "wir brauchen Milch, zwei Packungen Butter und Klopapier"

func (e *scanEnv) postJSON(t *testing.T, c *http.Cookie, path string, body any) (int, string) {
	t.Helper()
	b, _ := json.Marshal(body)
	resp := e.do(t, http.MethodPost, path, strings.NewReader(string(b)), "application/json", c, "")
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(raw)
}

// newList is a preview-shopping-list answer.
type newList struct {
	Name  string
	Items []previewItem
}

func (e *scanEnv) previewList(t *testing.T, text string, withAI bool) (int, newList, string) {
	t.Helper()
	status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/preview", map[string]any{"text": text, "ai": withAI})
	var out newList
	_ = json.Unmarshal([]byte(body), &out)
	return status, out, body
}

// An AI item holding a number the member never wrote asks for a check;
// "zwei Packungen" covers the 2, and a list number is no amount. A paste
// is the member's own and never checked.
func TestPreviewListMarksInventedNumbers(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	e.answer = streamAnswer("```\n1. Milch\n2 Packungen Butter\n500 g Kaffee\n```\n")
	status, l, body := e.previewList(t, ramble+" und Kaffee", true)
	<-e.seen
	if status != http.StatusOK || len(l.Items) != 3 || l.Items[0].Check || l.Items[1].Check || !l.Items[2].Check {
		t.Fatalf("ai: %d %s", status, body)
	}
	if _, l, body = e.previewList(t, "500 g Kaffee", false); len(l.Items) != 1 || l.Items[0].Check {
		t.Fatalf("plain: %s", body)
	}
}

func (e *scanEnv) annLists(t *testing.T) int {
	t.Helper()
	ls, err := e.lists.Lists(context.Background(), e.annID)
	if err != nil {
		t.Fatal(err)
	}
	return len(ls)
}

// A new list from the AI is the member's to check first: the answer comes
// back as items, and no list exists until the import creates it.
func TestPreviewListFromOwnText(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	e.answer = streamAnswer("```\nListe: Wocheneinkauf\nMilch\n2 Packungen Butter\nKlopapier\n```\n")

	status, l, body := e.previewList(t, ramble, true)
	if status != http.StatusOK {
		t.Fatalf("preview: %d %s", status, body)
	}
	// The member's words go to the model alone; the list import's reader reads its answer.
	if seen := <-e.seen; len(seen.user) != 1 || seen.user[0].Text != ramble {
		t.Errorf("the model got %+v", seen.user)
	}
	if l.Name != "Wocheneinkauf" || len(l.Items) != 3 || l.Items[1].Name != "Butter" || l.Items[1].Unit == nil || *l.Items[1].Unit != "Packungen" || l.Items[1].Line != nil {
		t.Fatalf("list: %s", body)
	}
	if n := e.annLists(t); n != 0 {
		t.Errorf("%d lists created", n)
	}
	// A plain paste reads the same way, with the line each item came from.
	status, l, body = e.previewList(t, "Liste: Vorrat\n\n2 l Milch", false)
	if status != http.StatusOK || l.Name != "Vorrat" || len(l.Items) != 1 || l.Items[0].Line == nil || *l.Items[0].Line != 3 {
		t.Fatalf("plain: %d %s", status, body)
	}
	// A name past 80 characters is cut as the list import cuts it, so creating the list takes it.
	e.answer = streamAnswer("```\nListe: " + strings.Repeat("Wocheneinkauf ", 10) + "\nMilch\n```\n")
	status, l, body = e.previewList(t, ramble, true)
	<-e.seen
	if status != http.StatusOK || l.Name != strings.TrimSpace(strings.Repeat("Wocheneinkauf ", 5)) {
		t.Fatalf("long name: %d %s", status, body)
	}
}

func TestPreviewListRefusals(t *testing.T) {
	e := newScanEnv(t)
	if status, _, body := e.previewList(t, ramble, true); status != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"ai_off"`) {
		t.Errorf("no model: %d %s", status, body)
	}
	// The image model serves when no text model is set, as a scan's text mode.
	e.useModels(t, ai.KindImage)
	// An empty answer is "nothing found", not a refusal.
	e.answer = streamAnswer("")
	if status, l, body := e.previewList(t, ramble, true); status != http.StatusOK || len(l.Items) != 0 || !strings.Contains(body, `"items":[]`) {
		t.Errorf("empty: %d %s", status, body)
	}
	<-e.seen
	for _, answer := range []string{
		"```\nListe: Leer\n```",
		"```\n" + strings.Repeat("x", 300) + "\n```", // a line too long is the answer's, never the member's
	} {
		e.answer = streamAnswer(answer)
		status, _, body := e.previewList(t, ramble, true)
		<-e.seen
		if status != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"no_items"`) || !strings.Contains(body, "body.text") {
			t.Errorf("answer %.20q: %d %s", answer, status, body)
		}
	}
	// Each failure of the model answers as a scan's reason would.
	for name, tc := range map[string]struct {
		answer func(http.ResponseWriter, *http.Request)
		status int
		code   string
	}{
		"down":    {func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "down", http.StatusServiceUnavailable) }, http.StatusBadGateway, "unreachable"},
		"refused": {providerAnswers(http.StatusForbidden), http.StatusBadGateway, "ai_refused"},
		// A list cut short would lose its last items unnoticed.
		"cut":     {cutAnswer("Milch\nButter\n"), http.StatusBadGateway, "ai_cut"},
		"timeout": {silentAnswer, http.StatusGatewayTimeout, "ai_timeout"},
	} {
		if name == "timeout" {
			defer ai.SetFirstByteTimeout(50 * time.Millisecond)()
		}
		e.answer = tc.answer
		status, _, body := e.previewList(t, ramble, true)
		<-e.seen
		if status != tc.status || !strings.Contains(body, `"code":"`+tc.code+`"`) {
			t.Errorf("%s: %d %s", name, status, body)
		}
	}
	// Session only: a token never spends the owner's model.
	b, _ := json.Marshal(map[string]any{"text": ramble, "ai": true})
	if resp := e.do(t, http.MethodPost, "/api/v1/shopping-lists/preview", strings.NewReader(string(b)), "application/json", nil, e.token); resp.StatusCode != http.StatusForbidden && resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("token: %d", resp.StatusCode)
	}
}

// A list request has its own deadline: the member waits on an open
// request, never the scan's half hour for a first byte.
func TestPreviewListDeadline(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	defer ai.SetListTimeout(50 * time.Millisecond)()
	e.answer = silentAnswer
	status, _, body := e.previewList(t, ramble, true)
	<-e.seen
	if status != http.StatusGatewayTimeout || !strings.Contains(body, `"code":"ai_timeout"`) {
		t.Fatalf("%d %s", status, body)
	}
}

// The deadline outlasts the 6½ minutes the owner docs measure for a list
// on their small reference machine, with a margin.
func TestListTimeoutOutlastsTheReferenceMachine(t *testing.T) {
	if d := ai.ListTimeout(); d < 8*time.Minute {
		t.Errorf("a list ends after %s, before the reference machine's 6½ minutes and a margin", d)
	}
}

// The writing route is gone: a new list is previewed, then imported.
func TestWriteListGone(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/write", map[string]string{"text": ramble, "defaultName": "Einkaufsliste"})
	if status != http.StatusNotFound && status != http.StatusMethodNotAllowed {
		t.Errorf("write: %d %s", status, body)
	}
	if len(e.seen) != 0 || e.annLists(t) != 0 {
		t.Error("the model was asked or a list made")
	}
}

// A list preview and a scan count on one limit: either answers the other's
// 429 while it runs.
func TestPreviewListSharesTheScanLimit(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	e.answer = blockingAnswer(release, "```\nMilch\n```\n")
	written := make(chan int, 1)
	go func() {
		status, _, _ := e.previewList(t, ramble, true)
		written <- status
	}()
	<-e.seen
	wantReason(t, e.start(t, e.ann, "text", "x", nil, pngPage), 429, "rate_limited ")
	close(release)
	if status := <-written; status != http.StatusOK {
		t.Fatalf("preview: %d", status)
	}

	release = make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	e.started(t, e.ann, "text", "x", nil, pngPage)
	<-e.seen
	status, _, body := e.previewList(t, ramble, true)
	if status != http.StatusTooManyRequests || !strings.Contains(body, `"code":"rate_limited"`) {
		t.Fatalf("preview beside a scan: %d %s", status, body)
	}
}

// silentAnswer sends nothing until the request ends.
func silentAnswer(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	w.(http.Flusher).Flush()
	<-r.Context().Done()
}

// previewItem is one item of a preview-shopping-items answer.
type previewItem struct {
	Name, NameKey, Department string
	Quantity                  *float64
	Unit, Note                *string
	Line                      *int
	Check                     bool
}

func (e *scanEnv) preview(t *testing.T, c *http.Cookie, listID, text string, withAI bool) (int, []previewItem, string) {
	t.Helper()
	status, body := e.postJSON(t, c, "/api/v1/shopping-lists/"+listID+"/preview", map[string]any{"text": text, "ai": withAI})
	var out struct{ Items []previewItem }
	_ = json.Unmarshal([]byte(body), &out)
	return status, out.Items, body
}

// annList makes ann a list holding "2 Zwiebeln".
func (e *scanEnv) annList(t *testing.T) string {
	t.Helper()
	l, err := e.lists.ImportList(context.Background(), e.annID, "2 Zwiebeln", "", "Einkauf")
	if err != nil {
		t.Fatal(err)
	}
	return l.ID
}

// The preview replaced writing into a list: the route is gone.
func TestWriteIntoGone(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/"+e.annList(t)+"/write", map[string]string{"text": "Eier"})
	if status != http.StatusNotFound && status != http.StatusMethodNotAllowed {
		t.Errorf("write into: %d %s", status, body)
	}
	if len(e.seen) != 0 {
		t.Error("the model was asked")
	}
}

func TestPreviewWritesNothing(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	id := e.annList(t)
	before := e.listItems(t, id)
	e.answer = streamAnswer("```\nMilch\n2 Packungen Butter\n```\n")
	status, items, body := e.preview(t, e.ann, id, ramble, true)
	<-e.seen
	if status != http.StatusOK || len(items) != 2 || items[1].Name != "Butter" || items[1].Line != nil {
		t.Fatalf("ai: %d %s", status, body)
	}
	if status, items, body := e.preview(t, e.ann, id, "Milch\nBrot", false); status != http.StatusOK || len(items) != 2 {
		t.Fatalf("plain: %d %s", status, body)
	}
	if after := e.listItems(t, id); after != before {
		t.Errorf("the list changed: %d items, was %d", after, before)
	}
}

func TestPreviewPlainLines(t *testing.T) {
	e := newScanEnv(t)
	id := e.annList(t)
	status, items, body := e.preview(t, e.ann, id, "\n2 l Milch\n\nBrot", false)
	if status != http.StatusOK || len(items) != 2 || items[0].Line == nil || *items[0].Line != 2 || items[1].Line == nil || *items[1].Line != 4 {
		t.Fatalf("%d %s", status, body)
	}
	if it := items[0]; it.NameKey != "milch" || it.Quantity == nil || *it.Quantity != 2 || it.Unit == nil || *it.Unit != "l" {
		t.Errorf("milch: %+v", it)
	}
	// Plain paste needs no model; text without an item is refused as the import refuses it.
	if status, _, body := e.preview(t, e.ann, id, "Obst:", false); status != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"no_items"`) {
		t.Errorf("no items: %d %s", status, body)
	}
}

func TestPreviewDepartment(t *testing.T) {
	e := newScanEnv(t)
	id := e.annList(t)
	ctx := context.Background()
	if err := e.lists.SetDepartment(ctx, e.annID, "Milch", shopping.Pantry); err != nil {
		t.Fatal(err)
	}
	_, items, body := e.preview(t, e.ann, id, "Milch\nBrot", false)
	if len(items) != 2 || items[0].Department != string(shopping.Pantry) || items[1].Department != string(shopping.DefaultDepartment("brot")) {
		t.Fatalf("%s", body)
	}
}

func TestPreviewAIEmptyIsNothingFound(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	id := e.annList(t)
	e.answer = streamAnswer("")
	status, _, body := e.preview(t, e.ann, id, ramble, true)
	<-e.seen
	if status != http.StatusOK || body == "" || !strings.Contains(body, `"items":[]`) {
		t.Fatalf("%d %s", status, body)
	}
}

func TestPreviewAIUnreadable(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	id := e.annList(t)
	// No item, a line too long, an answer past the model's length limit.
	for _, answer := range []string{"```\nListe: Leer\n```", "```\n" + strings.Repeat("x", 300) + "\n```", strings.Repeat("Milch\n", 12000)} {
		e.answer = streamAnswer(answer)
		status, _, body := e.preview(t, e.ann, id, ramble, true)
		<-e.seen
		if status != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"no_items"`) || !strings.Contains(body, "body.text") {
			t.Errorf("answer %.20q: %d %s", answer, status, body)
		}
	}
	// Without a model the AI path is off.
	e2 := newScanEnv(t)
	if status, _, body := e2.preview(t, e2.ann, e2.annList(t), ramble, true); status != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"ai_off"`) {
		t.Errorf("no model: %d %s", status, body)
	}
}

func TestPreviewHoldsSlot(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	id := e.annList(t)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	e.started(t, e.ann, "text", "x", nil, pngPage)
	<-e.seen
	status, _, body := e.preview(t, e.ann, id, ramble, true)
	if status != http.StatusTooManyRequests || !strings.Contains(body, `"code":"rate_limited"`) {
		t.Fatalf("preview beside a scan: %d %s", status, body)
	}
}

func TestPreviewForeignList(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	id := e.annList(t)
	for _, withAI := range []bool{true, false} {
		if status, _, body := e.preview(t, e.bob, id, "Eier", withAI); status != http.StatusNotFound {
			t.Errorf("ai %v: %d %s", withAI, status, body)
		}
	}
	if len(e.seen) != 0 {
		t.Error("a foreign list reached the model")
	}
}

func (e *scanEnv) listItems(t *testing.T, id string) int {
	t.Helper()
	l, err := e.lists.Get(context.Background(), e.annID, id)
	if err != nil {
		t.Fatal(err)
	}
	return len(l.Items)
}

// TestListAnswers holds a list answer to its contract, one closed code
// block, on both previews: prose or a fragment never becomes an item.
func TestListAnswers(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	id := e.annList(t)
	for name, tc := range map[string]struct {
		answer string
		status int
		code   string // the refusal's, else the items
		items  []string
	}{
		"prose": {answer: "Gerne! Ich habe deine Einkaufsliste erstellt. Sag Bescheid, wenn noch etwas fehlt.", status: 422, code: "no_items"},
		"chatter after a fenced list": {
			answer: "Hier ist deine Liste:\n```\nListe: Einkauf\nMilch\n2 Packungen Butter\n```\nSag Bescheid, wenn noch etwas fehlt!",
			status: 200, items: []string{"Milch", "Butter"},
		},
		"markdown table": {answer: "| Artikel | Menge |\n|---|---|\n| Milch | 1 l |\n| Butter | 2 Packungen |", status: 422, code: "no_items"},
		"json":           {answer: `{"items": ["Milch", "Butter"]}`, status: 422, code: "no_items"},
		"open fence":     {answer: "```\nListe: Einkauf\nMilch\n2 Packungen But", status: 502, code: "ai_cut"},
		"duplicates":     {answer: "```\nMilch\nMilch\n2 Packungen Butter\n```", status: 200, items: []string{"Milch", "Milch", "Butter"}},
		// More than the import's 200 items is the answer's fault, never the member's.
		"250 lines": {answer: "```\n" + strings.Repeat("Milch\n", 250) + "```", status: 422, code: "no_items"},
	} {
		t.Run(name, func(t *testing.T) {
			check := func(what string, status int, items []previewItem, body string) {
				var names []string
				for _, it := range items {
					names = append(names, it.Name)
				}
				if status != tc.status || (tc.code != "" && !strings.Contains(body, `"code":"`+tc.code+`"`)) || !slices.Equal(names, tc.items) {
					t.Errorf("%s: %d %s", what, status, body)
				}
			}
			e.answer = streamAnswer(tc.answer)
			status, l, body := e.previewList(t, ramble, true)
			<-e.seen
			check("new list", status, l.Items, body)

			e.answer = streamAnswer(tc.answer)
			status, items, body := e.preview(t, e.ann, id, ramble, true)
			<-e.seen
			check("list", status, items, body)
		})
	}
}
