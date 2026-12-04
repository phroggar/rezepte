// Package i18n owns the set of interface languages.
//
// The set is written down exactly once, in locales.json beside this file,
// and both sides read it: this package embeds it, and frontend/vite.config.ts
// generates Paraglide's inlang settings (frontend/project.inlang/settings.json)
// from it before Paraglide compiles the frontend. It lives in the Go module
// because go:embed cannot leave it, and it holds nothing but the languages -
// the rest of the inlang settings is frontend build configuration and stays
// in vite.config.ts - and the reader for the catalogs the service embeds.
//
// Adding a language is therefore that file plus its catalog in
// frontend/messages/; nothing in Go changes.
package i18n

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"slices"
	"strings"
)

//go:embed locales.json
var localesJSON []byte

// settings mirrors locales.json, whose keys are named after the inlang
// settings fields they become.
type settings struct {
	BaseLocale string   `json:"baseLocale"`
	Locales    []string `json:"locales"`
	// Names are the languages' names in English, for the AI prompt, which
	// tells the model which language to write in. Not an inlang field.
	Names map[string]string `json:"names"`
}

var parsed = mustParse(localesJSON)

// Locales returns the interface languages in the order locales.json lists
// them, which is the order the language picker shows. The caller gets its own
// copy.
func Locales() []string {
	return slices.Clone(parsed.Locales)
}

// BaseLocale returns the language everything falls back to: a string missing
// from a catalog, a browser asking for a language the app does not have,
// and an instance whose operator configured none.
func BaseLocale() string {
	return parsed.BaseLocale
}

// EnglishName returns the language's name in English ("German" for "de"),
// "" for a locale the app does not have.
func EnglishName(locale string) string {
	return parsed.Names[locale]
}

// mustParse panics on a broken file. It is embedded, so a broken one can only
// come from a commit, and TestLocalesJSONParses fails on that commit first.
func mustParse(raw []byte) settings {
	s, err := parse(raw)
	if err != nil {
		panic("i18n: " + err.Error())
	}
	return s
}

func parse(raw []byte) (settings, error) {
	var s settings
	if err := json.Unmarshal(raw, &s); err != nil {
		return settings{}, fmt.Errorf("parse locales.json: %w", err)
	}
	if len(s.Locales) == 0 {
		return settings{}, fmt.Errorf("locales.json lists no locales")
	}
	if !slices.Contains(s.Locales, s.BaseLocale) {
		return settings{}, fmt.Errorf("locales.json: baseLocale %q is not in locales %v", s.BaseLocale, s.Locales)
	}
	for _, l := range s.Locales {
		if s.Names[l] == "" {
			return settings{}, fmt.Errorf("locales.json: no English name for %q in names", l)
		}
	}
	return s, nil
}

// Catalogs reads every messages/<locale>.json in fsys, keyed by locale. A
// catalog is embedded, so a broken one panics at start.
func Catalogs(fsys fs.FS) map[string]map[string]string {
	entries, err := fs.ReadDir(fsys, "messages")
	if err != nil {
		panic(err)
	}
	out := map[string]map[string]string{}
	for _, e := range entries {
		raw, err := fs.ReadFile(fsys, "messages/"+e.Name())
		if err != nil {
			panic(err)
		}
		var m map[string]string
		if err := json.Unmarshal(raw, &m); err != nil {
			panic(fmt.Errorf("catalog %s: %w", e.Name(), err))
		}
		out[strings.TrimSuffix(e.Name(), ".json")] = m
	}
	return out
}

// Filter keeps the string entries of a frontend catalog whose key keep
// accepts: the copy a service package embeds out of messages/<locale>.json.
func Filter(raw []byte, keep func(key string) bool) (map[string]string, error) {
	var all map[string]any
	if err := json.Unmarshal(raw, &all); err != nil {
		return nil, fmt.Errorf("parse catalog: %w", err)
	}
	out := map[string]string{}
	for k, v := range all {
		if s, ok := v.(string); ok && keep(k) {
			out[k] = s
		}
	}
	return out, nil
}

// Lookup returns key in locale from catalogs (as Catalogs reads them),
// falling back to the base locale for a locale or key the catalog lacks;
// ok is false when the base catalog lacks it too.
func Lookup(catalogs map[string]map[string]string, locale, key string) (string, bool) {
	if s, ok := catalogs[locale][key]; ok {
		return s, true
	}
	s, ok := catalogs[BaseLocale()][key]
	return s, ok
}
