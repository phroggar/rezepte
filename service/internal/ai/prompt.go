package ai

import (
	"embed"
	"encoding/json"
	"fmt"

	"github.com/s-frei/rezepte/service/internal/i18n"
)

//go:embed messages/*.json
var messageFiles embed.FS

const baseLocale = "en"

// promptKeys are the catalog keys the service reads. The prefix
// ai_instruction_ also matches UI copy, so the keys are listed.
var promptKeys = []string{"ai_instruction_recipe", "ai_instruction_scan", "ai_test_joke_prompt", "ai_test_image_prompt"}

var catalogs = i18n.Catalogs(messageFiles)

// FilterCatalog keeps the prompt keys of a frontend catalog: the copy the
// service sends to the model.
func FilterCatalog(raw []byte) (map[string]string, error) {
	var all map[string]any
	if err := json.Unmarshal(raw, &all); err != nil {
		return nil, fmt.Errorf("parse catalog: %w", err)
	}
	out := map[string]string{}
	for _, k := range promptKeys {
		if s, ok := all[k].(string); ok {
			out[k] = s
		}
	}
	return out, nil
}

// text returns key in locale, falling back to English.
func text(locale, key string) string {
	if s := catalogs[locale][key]; s != "" {
		return s
	}
	return catalogs[baseLocale][key]
}

// ScanPrompt is the recipe format followed by the scan addendum, in the
// member's language.
func ScanPrompt(locale string) string {
	return text(locale, "ai_instruction_recipe") + "\n\n" + text(locale, "ai_instruction_scan")
}
