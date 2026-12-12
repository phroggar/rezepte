package ai_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipe"
)

// TestPromptSnapshots keeps every request the app sends as text in
// testdata/prompts, so a change to a template or to how a request is put
// together shows in the diff as what the model really reads.
func TestPromptSnapshots(t *testing.T) {
	photo := []ai.Photo{{Data: []byte("jpeg"), MIME: "image/jpeg"}}
	for _, loc := range []string{"de", "en"} {
		sample := rouladen()
		untitled := sample
		untitled.Title = ""
		refine := func(r recipe.Input, note string, photos []ai.Photo) ai.Request {
			mode := ai.ModeText
			if photos != nil {
				mode = ai.ModePhoto
			}
			return ai.RefineRequest(ai.Input{Mode: mode, Locale: loc, Photos: photos, Refine: &ai.RefineInput{Recipe: r, Note: note, Lang: loc}})
		}
		cases := map[string]string{
			"chat-recipe":        ai.Instruction(loc, ai.FormatRecipe),
			"chat-list":          ai.Instruction(loc, ai.FormatList),
			"list":               ai.Prompt(loc, ai.FormatList, ai.SourceList),
			"import-text":        show(ai.ScanRequest(ai.Input{Mode: ai.ModeText, Locale: loc, Text: "Pfannkuchen …"})),
			"import-photo":       show(ai.ScanRequest(ai.Input{Mode: ai.ModePhoto, Locale: loc, Photos: photo})),
			"import-text-keep":   show(ai.ScanRequest(ai.Input{Mode: ai.ModeText, Locale: loc, Text: "Pancakes …", KeepLanguage: true})),
			"import-photo-keep":  show(ai.ScanRequest(ai.Input{Mode: ai.ModePhoto, Locale: loc, Photos: photo, KeepLanguage: true})),
			"refine-note":        show(refine(sample, "Sechs Portionen", nil)),
			"refine-untitled":    show(refine(untitled, "Sechs Portionen", nil)),
			"refine-photo":       show(refine(sample, "", photo)),
			"refine-photo-note":  show(refine(sample, "Nur die Zeiten", photo)),
			"refine-empty-photo": show(refine(recipe.Input{Servings: 4}, "", photo)),
		}
		for name, got := range cases {
			path := filepath.Join("testdata", "prompts", loc, name+".txt")
			if *update {
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(got+"\n"), 0o644); err != nil {
					t.Fatal(err)
				}
				continue
			}
			want, err := os.ReadFile(path)
			if err != nil || string(want) != got+"\n" {
				t.Errorf("%s is stale; run: mise exec -- go test ./internal/ai -run TestPromptSnapshots -update", path)
			}
		}
	}
}

// show writes a request as the model reads it: the system prompt, then
// the user turn's parts, a photo as a marker, then the answer's schema.
func show(r ai.Request) string {
	var b strings.Builder
	b.WriteString("=== system\n" + r.System + "\n\n=== user")
	for _, p := range r.User {
		if p.Image != nil {
			fmt.Fprintf(&b, "\n\n[photo %s]", p.MIME)
		} else {
			b.WriteString("\n\n" + p.Text)
		}
	}
	if r.Schema != nil {
		schema, _ := json.Marshal(r.Schema)
		fmt.Fprintf(&b, "\n\n=== schema, max_tokens %d\n%s", r.MaxTokens, schema)
	}
	return b.String()
}
