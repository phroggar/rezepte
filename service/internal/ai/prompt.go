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
var promptKeys = []string{
	"ai_instruction_recipe", "ai_instruction_list", "ai_instruction_app",
	"ai_instruction_source_pages", "ai_instruction_source_own",
	"ai_test_joke_prompt", "ai_test_image_prompt",
}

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

// Format is the shape the model answers in: the same text a member copies
// into an AI chat.
type Format int

// The formats: a recipe, or a shopping list.
const (
	FormatRecipe Format = iota
	FormatList
)

// Source is what the model reads below the prompt.
type Source int

// The sources.
const (
	SourcePages   Source = iota // photographed pages or their recognized text
	SourceOwnText               // the member's own text, typed or dictated
)

var formatKeys = map[Format]string{FormatRecipe: "ai_instruction_recipe", FormatList: "ai_instruction_list"}

var sourceKeys = map[Source]string{SourcePages: "ai_instruction_source_pages", SourceOwnText: "ai_instruction_source_own"}

// Prompt is the system prompt when Rezepte itself asks the model: the
// format, the rules for the app asking, and how to read the source, in the
// member's language.
func Prompt(locale string, f Format, s Source) string {
	return text(locale, formatKeys[f]) + "\n\n" + text(locale, "ai_instruction_app") + "\n\n" + text(locale, sourceKeys[s])
}
