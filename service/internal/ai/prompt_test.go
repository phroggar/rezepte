package ai

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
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

func TestScanPromptEveryLanguage(t *testing.T) {
	raw, err := os.ReadFile("../i18n/locales.json")
	if err != nil {
		t.Fatal(err)
	}
	var l struct{ Locales []string }
	if err := json.Unmarshal(raw, &l); err != nil || len(l.Locales) == 0 {
		t.Fatalf("locales: %v", err)
	}
	for _, loc := range l.Locales {
		p := ScanPrompt(loc)
		if !strings.Contains(p, catalogs[loc]["ai_instruction_recipe"]) || !strings.Contains(p, catalogs[loc]["ai_instruction_scan"]) || catalogs[loc]["ai_instruction_scan"] == "" {
			t.Errorf("%s: prompt lacks a part", loc)
		}
	}
}

func TestScanPromptFallsBackToEnglish(t *testing.T) {
	if ScanPrompt("xx") != ScanPrompt("en") || ScanPrompt("en") == "" {
		t.Error("unknown locale does not fall back to en")
	}
}
