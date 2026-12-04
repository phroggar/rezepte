package ai_test

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/ai"
)

const ramble = "wir brauchen Milch, zwei Packungen Butter und Klopapier"

func (e *scanEnv) postJSON(t *testing.T, c *http.Cookie, path string, body any) (int, string) {
	t.Helper()
	b, _ := json.Marshal(body)
	resp := e.do(t, http.MethodPost, path, strings.NewReader(string(b)), "application/json", c, "")
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(raw)
}

func TestWriteListFromOwnText(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	e.answer = streamAnswer("```\nListe: Wocheneinkauf\nMilch\n2 Packungen Butter\nKlopapier\n```\n")

	status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/write", map[string]string{"text": ramble, "defaultName": "Einkaufsliste"})
	if status != http.StatusCreated {
		t.Fatalf("write: %d %s", status, body)
	}
	// The member's words go to the model alone; the list import reads its answer.
	if seen := <-e.seen; len(seen.user) != 1 || seen.user[0].Text != ramble {
		t.Errorf("the model got %+v", seen.user)
	}
	var l struct {
		ID, Name string
		Items    []struct {
			Name string
			Unit *string
		}
	}
	_ = json.Unmarshal([]byte(body), &l)
	if l.Name != "Wocheneinkauf" || len(l.Items) != 3 || l.Items[1].Name != "Butter" || l.Items[1].Unit == nil || *l.Items[1].Unit != "Packungen" {
		t.Fatalf("list: %s", body)
	}

	// More items for the list: its name stays.
	e.answer = streamAnswer("Liste: Anders\nNudeln\n")
	status, body = e.postJSON(t, e.ann, "/api/v1/shopping-lists/"+l.ID+"/write", map[string]string{"text": "noch Nudeln"})
	<-e.seen
	if status != http.StatusOK || !strings.Contains(body, `"name":"Wocheneinkauf"`) || !strings.Contains(body, `"name":"Nudeln"`) {
		t.Fatalf("write into: %d %s", status, body)
	}
	// Someone else's list costs no model request.
	if status, _ := e.postJSON(t, e.bob, "/api/v1/shopping-lists/"+l.ID+"/write", map[string]string{"text": "Eier"}); status != http.StatusNotFound {
		t.Errorf("foreign list: %d", status)
	}
	if len(e.seen) != 0 {
		t.Error("a foreign list reached the model")
	}
}

func TestWriteListRefusals(t *testing.T) {
	e := newScanEnv(t)
	in := map[string]string{"text": ramble, "defaultName": "Einkaufsliste"}
	if status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/write", in); status != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"ai_off"`) {
		t.Errorf("no model: %d %s", status, body)
	}
	// The image model serves when no text model is set, as a scan's text mode.
	e.useModels(t, ai.KindImage)
	for answer, want := range map[string]string{
		"":                              `"code":"no_items"`,
		"Liste: Leer\n":                 `"code":"no_items"`,
		strings.Repeat("x", 300) + "\n": `"code":"no_items"`, // a line too long is the answer's, never the member's
	} {
		e.answer = streamAnswer(answer)
		status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/write", in)
		<-e.seen
		if status != http.StatusUnprocessableEntity || !strings.Contains(body, want) || !strings.Contains(body, "body.text") {
			t.Errorf("answer %.20q: %d %s", answer, status, body)
		}
	}
	e.answer = func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "down", http.StatusServiceUnavailable) }
	status, body := e.postJSON(t, e.ann, "/api/v1/shopping-lists/write", in)
	<-e.seen
	if status != http.StatusBadGateway || !strings.Contains(body, `"code":"unreachable"`) {
		t.Errorf("model down: %d %s", status, body)
	}
	// Session only: a token never spends the owner's model.
	b, _ := json.Marshal(in)
	if resp := e.do(t, http.MethodPost, "/api/v1/shopping-lists/write", strings.NewReader(string(b)), "application/json", nil, e.token); resp.StatusCode != http.StatusForbidden && resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("token: %d", resp.StatusCode)
	}
}
