package ai_test

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

var update = flag.Bool("update", false, "rewrite golden files: the e2e streams in frontend/e2e/fixtures, the prompts in testdata/prompts")

// The e2e scan specs stub the watch stream with what the service sends for
// a recorded answer (`<name>.txt` beside `<name>.sse`): a preview for every
// line that changes what the answer reads as, then the draft. Generating
// them from the parser keeps the stubs from drifting away from it. The
// draft is the whole answer's preview: these answers close their fence and
// name no source, so cut, duplicate and photo stay unset as in FromText.
func TestScanStreamFixtures(t *testing.T) {
	answers, err := filepath.Glob("testdata/scan-fixtures/*.txt")
	if err != nil || len(answers) == 0 {
		t.Fatalf("no answers: %v", err)
	}
	for _, path := range answers {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		if _, ok := recipeimport.ReadText(text); !ok {
			t.Fatalf("%s reads as no recipe", path)
		}
		encode := func(d any) []byte {
			b, err := json.Marshal(d)
			if err != nil {
				t.Fatal(err)
			}
			return b
		}
		var out bytes.Buffer
		out.WriteString(": ping\n\n")
		var last []byte
		for i, c := range text {
			if c != '\n' {
				continue
			}
			if p := encode(recipeimport.Preview(text[:i+1], nil)); !bytes.Equal(p, last) {
				out.WriteString("event: preview\ndata: " + string(p) + "\n\n")
				last = p
			}
		}
		out.WriteString("event: draft\ndata: " + string(encode(recipeimport.Preview(text, nil).DraftAnswer)) + "\n\n")
		sse := strings.TrimSuffix(path, ".txt") + ".sse"
		if *update {
			if err := os.WriteFile(sse, out.Bytes(), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if got, err := os.ReadFile(sse); err != nil || !bytes.Equal(got, out.Bytes()) {
			t.Errorf("%s is stale; run: mise exec -- go test ./internal/ai -run TestScanStreamFixtures -update", sse)
		}
	}
}
