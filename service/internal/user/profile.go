package user

import (
	"cmp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/i18n"
)

// Color is a palette token identifying a person wherever the UI names them.
// It is a token name, never a color value: the values live in
// frontend/src/app.css, which is the only place that decides what "sage"
// looks like in either theme.
type Color string

// Colors is the palette, in the order the picker shows it and the order
// ColorUsage returns. This slice owns that order; app.css and
// frontend/src/lib/user/color.ts restate the names, never the order's
// meaning.
var Colors = []Color{"amber", "clay", "rose", "plum", "sage", "olive", "teal", "slate"}

// ColorCount is one palette entry and how many accounts hold it.
type ColorCount struct {
	Color Color `json:"color" enum:"amber,clay,rose,plum,sage,olive,teal,slate" doc:"Palette token"`
	Count int   `json:"count" doc:"How many accounts hold it"`
}

// MaxDisplayName is counted in runes, not bytes: a name of umlauts is as
// long as a name of ASCII to the person typing it.
const MaxDisplayName = 64

// ParseColor accepts exactly the palette, exactly as written. There is no
// trimming and no case folding - the value comes from a closed set the API
// declares as an enum, so anything else is a client error rather than a
// typo to be repaired.
func ParseColor(s string) (Color, error) {
	if !slices.Contains(Colors, Color(s)) {
		return "", ErrInvalidColor
	}
	return Color(s), nil
}

// Locale is the interface language of one account. It is a display choice
// and nothing else: recipe content is stored in whatever language it was
// written in and is never translated.
type Locale string

// Locales is the set of interface languages, in the order the picker shows
// them, and BaseLocale the one everything falls back to. Neither is written
// down here: both come from the inlang project settings the frontend is
// compiled from (see package i18n), so a language added there is accepted,
// documented and defaulted to by the service with no Go change.
var (
	Locales    = toLocales(i18n.Locales())
	BaseLocale = Locale(i18n.BaseLocale())
)

func toLocales(ss []string) []Locale {
	out := make([]Locale, len(ss))
	for i, s := range ss {
		out[i] = Locale(s)
	}
	return out
}

// Schema makes Locales the enum every API field of this type carries, so no
// request or response field needs an `enum:"..."` tag of its own - a tag
// would be a second list, and one left behind would reject a new language
// with a 422 that ParseLocale does not agree with.
//
// Returned by value so both Locale and *Locale fields pick it up: huma looks
// the interface up on the dereferenced type.
func (Locale) Schema(huma.Registry) *huma.Schema {
	values := make([]any, len(Locales))
	for i, l := range Locales {
		values[i] = string(l)
	}
	return &huma.Schema{Type: huma.TypeString, Enum: values}
}

// ParseLocale accepts exactly the set above, exactly as written. There is no
// case folding and no BCP 47 parsing: the value becomes a Paraglide locale id,
// which is one of the literals in the settings.
func ParseLocale(s string) (Locale, error) {
	if !slices.Contains(Locales, Locale(s)) {
		return "", ErrInvalidLocale
	}
	return Locale(s), nil
}

// normalizeDisplayName produces the value the column stores. An empty name
// falls back to the username, which is what lets the column be NOT NULL and
// why no client ever has to fall back itself: the API always sends something
// printable.
func normalizeDisplayName(displayName, username string) (string, error) {
	name := strings.TrimSpace(displayName)
	if name == "" {
		name = strings.TrimSpace(username)
	}
	if utf8.RuneCountInString(name) > MaxDisplayName {
		return "", ErrDisplayNameTooLong
	}
	for _, r := range name {
		// A newline in a name breaks every layout that shows it on one line,
		// and a control character is never something anyone meant to type.
		if unicode.IsControl(r) {
			return "", ErrInvalidDisplayName
		}
	}
	return name, nil
}

// fillPalette turns the grouped counts of the users table into one entry per
// palette color, in palette order, zeros included. The query cannot invent
// rows for colors nobody holds, so they are filled in here.
func fillPalette(rows map[Color]int) []ColorCount {
	out := make([]ColorCount, len(Colors))
	for i, c := range Colors {
		out[i] = ColorCount{Color: c, Count: rows[c]}
	}
	return out
}

// leastUsed returns the color the fewest accounts hold, ties broken by
// palette order. Least-used rather than first-free because duplicates are
// allowed, so the two differ once every color is taken, and spreading the
// people out is the property worth keeping. counts must come from
// fillPalette, so it is complete and in palette order.
func leastUsed(counts []ColorCount) Color {
	// MinFunc returns the first of several minima, which is the tie-break.
	return slices.MinFunc(counts, func(a, b ColorCount) int { return cmp.Compare(a.Count, b.Count) }).Color
}
