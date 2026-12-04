package i18n

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLocalesJSONParses(t *testing.T) {
	if _, err := parse(localesJSON); err != nil {
		t.Fatal(err)
	}
}

func TestBaseLocaleIsEnglish(t *testing.T) {
	// English is the instance default an operator gets without configuring
	// anything, and the language the user docs are shot in.
	if got := BaseLocale(); got != "en" {
		t.Errorf("BaseLocale() = %q, want en", got)
	}
}

func TestParseRejectsABaseLocaleOutsideTheSet(t *testing.T) {
	if _, err := parse([]byte(`{"baseLocale":"fr","locales":["en","de"]}`)); err == nil {
		t.Fatal("parse accepted a baseLocale that is not in locales")
	}
}

func TestParseRejectsALocaleWithoutAName(t *testing.T) {
	if _, err := parse([]byte(`{"baseLocale":"en","locales":["en","de"],"names":{"en":"English"}}`)); err == nil {
		t.Fatal("parse accepted a locale without an English name")
	}
}

func TestParseRejectsAnEmptySet(t *testing.T) {
	if _, err := parse([]byte(`{"baseLocale":"en","locales":[]}`)); err == nil {
		t.Fatal("parse accepted an empty locale set")
	}
}

func TestLocalesReturnsACopy(t *testing.T) {
	a := Locales()
	a[0] = "changed"
	if Locales()[0] == "changed" {
		t.Fatal("Locales shares its backing array with the caller")
	}
}

// A language in the settings without a catalog would compile: Paraglide
// falls back to the base locale for every missing message, so the interface
// would silently render English under another language's name.
func TestEveryLocaleHasACatalog(t *testing.T) {
	for _, l := range Locales() {
		// The tests run in service/internal/i18n, three levels below the
		// repository root.
		path := filepath.Join("..", "..", "..", "frontend", "messages", l+".json")
		if _, err := os.Stat(path); err != nil {
			t.Errorf("no message catalog for %q: %v", l, err)
		}
	}
}

func TestFilterKeepsAcceptedStrings(t *testing.T) {
	got, err := Filter([]byte(`{"$schema":"x","mail_a":"A","mail_b":{"n":1},"ui":"U"}`), func(k string) bool { return k != "ui" })
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got["mail_a"] != "A" || got["$schema"] != "x" {
		t.Fatalf("Filter = %v", got)
	}
}

func TestLookupFallsBackToTheBaseLocale(t *testing.T) {
	catalogs := map[string]map[string]string{BaseLocale(): {"k": "base", "only": "base only"}, "de": {"k": "de"}}
	for _, tc := range []struct{ locale, key, want string }{
		{"de", "k", "de"}, {"de", "only", "base only"}, {"xx", "k", "base"},
	} {
		if got, ok := Lookup(catalogs, tc.locale, tc.key); !ok || got != tc.want {
			t.Errorf("Lookup(%s, %s) = %q, %v; want %q", tc.locale, tc.key, got, ok, tc.want)
		}
	}
	if _, ok := Lookup(catalogs, "de", "missing"); ok {
		t.Error("Lookup found a key no catalog has")
	}
}
