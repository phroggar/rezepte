package ai

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// The embedded copy is generated from frontend/messages; a key added there
// without `mise run //service:generate` fails here, inside `mise run check`.
func TestMessagesMatchFrontend(t *testing.T) {
	files, _ := filepath.Glob("../../../frontend/messages/*.json")
	if len(files) == 0 {
		t.Fatal("no frontend catalogs found")
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		want, err := FilterCatalog(raw)
		if err != nil {
			t.Fatal(err)
		}
		locale := strings.TrimSuffix(filepath.Base(f), ".json")
		if got := catalogs[locale]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: embedded copy is stale; run mise run //service:generate", locale)
		}
	}
}

func TestMessagesHoldOnlyPromptKeys(t *testing.T) {
	for locale, keys := range catalogs {
		if len(keys) != len(promptKeys) {
			t.Errorf("%s: %d keys, want %d", locale, len(keys), len(promptKeys))
		}
		for _, k := range promptKeys {
			if keys[k] == "" {
				t.Errorf("%s: %q missing", locale, k)
			}
		}
	}
}

func TestPromptEveryLanguage(t *testing.T) {
	raw, err := os.ReadFile("../i18n/locales.json")
	if err != nil {
		t.Fatal(err)
	}
	var l struct{ Locales []string }
	if err := json.Unmarshal(raw, &l); err != nil || len(l.Locales) == 0 {
		t.Fatalf("locales: %v", err)
	}
	for _, loc := range l.Locales {
		for f, fk := range formatKeys {
			for s, sk := range sourceKeys {
				want := []string{catalogs[loc][fk], catalogs[loc]["ai_instruction_app"], catalogs[loc][sk]}
				if got := Prompt(loc, f, s); got != strings.Join(want, "\n\n") || slices.Contains(want, "") {
					t.Errorf("%s, %s + %s: a piece is missing or empty", loc, fk, sk)
				}
			}
		}
	}
}

func TestScanPromptBySource(t *testing.T) {
	own := ScanRequest(Input{Mode: ModeText, Locale: "de", Text: "4 Eier"})
	pages := ScanRequest(Input{Mode: ModeText, Locale: "de", Text: "4 Eier", Photos: []Photo{{}}})
	if own.System != Prompt("de", FormatRecipe, SourceOwnText) || pages.System != Prompt("de", FormatRecipe, SourcePages) {
		t.Error("a text without pages is not read as own text, or one with pages not as pages")
	}
}

func TestPromptFallsBackToEnglish(t *testing.T) {
	if Prompt("xx", FormatList, SourcePages) != Prompt("en", FormatList, SourcePages) || Prompt("en", FormatList, SourcePages) == "" {
		t.Error("unknown locale does not fall back to en")
	}
}
