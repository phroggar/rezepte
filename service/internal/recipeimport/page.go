package recipeimport

import (
	"slices"
	"strings"
)

// Page is what a reader found, before it becomes a recipe.Input.
type Page struct {
	Title       string
	Description string
	Servings    int // 0 = not found
	PrepMinutes *int
	CookMinutes *int
	Groups      []PageGroup
	Steps       []string
	Keywords    []string // the page's own; Build keeps only those matching a tag
	Tags        []string // a "Tags:" line's; Build keeps every one
	Authors     []string // names of every author; Build keeps them out of the tags
	PhotoURL    string   // absolute, "" = none
	SourceURL   string   // canonical or entered, a "Source:" link in pasted text
	SourceName  string
	Language    string   // tag of the table it was read with, "" = every table
	Hints       []string `json:",omitempty"` // hint codes an AI answer noticed about itself (hintLine)
	// Sent is the text an AI answer was written from, "" for none: Build
	// marks the numbers the answer holds and Sent does not (invented.go).
	Sent string `json:"-"`
}

// PageGroup is an ingredient group as written: its name ("" for none) and
// its raw lines.
type PageGroup struct {
	Name  string
	Lines []string
}

// hintLine reads l as the import format's hint line, "Hints: unreadable,
// estimated" or "Hinweise: unlesbar", with every table's key and code
// words, ignoring case, and says whether it is one: a key and only code
// words. Any other line ("Hinweise: am Vortag zubereiten") is content.
func hintLine(l string) ([]string, bool) {
	k, v, ok := strings.Cut(l, ":")
	if !ok || !slices.ContainsFunc(anyLanguage.hintKeys, func(h string) bool { return strings.EqualFold(h, strings.TrimSpace(k)) }) {
		return nil, false
	}
	var hs []string
	for w := range strings.SplitSeq(v, ",") {
		c := keyOf(anyLanguage.hintWords, strings.TrimSpace(w))
		if c == "" {
			return nil, false
		}
		if !slices.Contains(hs, c) {
			hs = append(hs, c)
		}
	}
	return hs, true
}
