package recipeimport

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// matchKey is an ingredient name as two names are matched, in any
// language: case-folded (ß as ss, a final sigma as sigma), NFKD, a
// diacritic on a Latin, Greek or Cyrillic letter stripped, and only
// letters, digits and other scripts' marks (Thai, Indic vowel signs are
// letters there), every other run one space. matchKey("Crème
// fraîche") = "creme fraiche"; matchKey("Weizenmehl, Type 405") =
// "weizenmehl type 405".
func matchKey(name string) string {
	var b strings.Builder
	space, latin := false, false // latin: the last letter takes diacritics off
	for _, r := range norm.NFKD.String(cases.Fold().String(name)) {
		switch {
		case unicode.Is(unicode.Mn, r) && latin:
		case unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r):
			if space && b.Len() > 0 {
				b.WriteByte(' ')
			}
			b.WriteRune(r)
			space = false
			if !unicode.IsMark(r) {
				latin = unicode.In(r, unicode.Latin, unicode.Greek, unicode.Cyrillic)
			}
		default:
			space, latin = true, false
		}
	}
	return b.String()
}

// osa is the optimal string alignment distance of a and b: insertions,
// deletions, substitutions and swaps of two neighbors, each 1, no
// substring edited twice.
func osa(a, b []rune) int {
	d := make([][]int, len(a)+1)
	for i := range d {
		d[i] = make([]int, len(b)+1)
		d[i][0] = i
	}
	for j := range d[0] {
		d[0][j] = j
	}
	for i := 1; i <= len(a); i++ {
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			d[i][j] = min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+cost)
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				d[i][j] = min(d[i][j], d[i-2][j-2]+1)
			}
		}
	}
	return d[len(a)][len(b)]
}

// numbers are a key's numbers: each standalone number and each run of two
// digits or more inside a word, "405" in "weizenmehl type 405" and in
// "mehl typ405". One digit inside a word is an OCR slip ("weizenmeh1").
func numbers(key string) []string {
	var out []string
	for w := range strings.FieldsSeq(key) {
		for _, n := range digits.FindAllString(w, -1) {
			if n == w || utf8.RuneCountInString(n) > 1 {
				out = append(out, n)
			}
		}
	}
	return out
}

var digits = regexp.MustCompile(`\p{Nd}+`)

// sameName is how far apart two names that name the same ingredient are
// (a page's OCR typo, a plural), -1 for two ingredients. The edit budget
// grows with the shorter key: under 6 runes none, under 10 one, else two;
// the lengths differ by no more, and the numbers are equal ("Type 405"
// is no "Type 1050", "T45" no "T55"). sameName("Weizenmehl", "Weizenrnehl") =
// 2; sameName("Salz", "Malz") = -1.
func sameName(a, b string) int {
	x, y := []rune(matchKey(a)), []rune(matchKey(b))
	if len(x) == 0 || len(y) == 0 || !slices.Equal(numbers(string(x)), numbers(string(y))) {
		return -1
	}
	short := min(len(x), len(y))
	budget := 0
	switch {
	case short >= 10:
		budget = 2
	case short >= 6:
		budget = 1
	}
	if max(len(x), len(y))-short > budget {
		return -1
	}
	if d := osa(x, y); d <= budget {
		return d
	}
	return -1
}

// relatedName says whether one name holds the other, at its start, at its
// end or as a whole word, the shorter at least 4 runes: "Mehl" and
// "Weizenmehl", "sugar" and "powdered sugar". Never "Ei" in "Weizenmehl",
// "Reis" in "Preiselbeeren" or "Öl" in "Kölsch".
func relatedName(a, b string) bool {
	x, y := matchKey(a), matchKey(b)
	if utf8.RuneCountInString(x) > utf8.RuneCountInString(y) {
		x, y = y, x
	}
	if utf8.RuneCountInString(x) < 4 || x == y {
		return false
	}
	return strings.HasPrefix(y, x) || strings.HasSuffix(y, x) || slices.Contains(strings.Fields(y), x)
}

// SameOrRelated says whether names a and b name one thing as pairRows
// matches a typed row with a page's line: a few edits apart (sameName)
// or one holding the other at a word's edge (relatedName). A refine
// tells a page's dish from the recipe's by its title with it.
func SameOrRelated(a, b string) bool { return sameName(a, b) >= 0 || relatedName(a, b) }

// HoldsName says whether text holds name's words whole, as matchKey
// folds both: "Grüner Tee" holds "Tee", "Ohne Tag Sonntag." holds
// "sonntag"; "Eistee" and "Reis" hold no "Tee" or "Eis".
func HoldsName(text, name string) bool {
	x := matchKey(name)
	return x != "" && strings.Contains(" "+matchKey(text)+" ", " "+x+" ")
}
