package recipeimport

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/s-frei/rezepte/service/internal/recipe"
)

// values are numbers by value.
type values []float64

// has says whether v is one of vs, two decimals close: "⅓" covers 0.33.
func (vs values) has(v float64) bool {
	return slices.ContainsFunc(vs, func(x float64) bool { return math.Abs(x-v) < 0.01 })
}

// sentNumbers are what a member's text says, to hold an AI answer
// against: every number anywhere in it, and every duration in minutes.
type sentNumbers struct {
	nums, minutes values
}

// amount is one number written in digits. parts are a mixed number's
// whole and fraction ("4 ½") or a slash number's two sides ("180/160"),
// which slash marks: either side may be meant, not the fraction.
type amount struct {
	v     float64
	parts values
	slash bool
}

// readNum reads one matched amount with every table's separators.
func readNum(s string) amount {
	n := amount{v: readNumber(s, anyLanguage)}
	r := []rune(s)
	if f := strings.Fields(s); len(f) == 2 {
		n.parts = values{parseNumber(f[0]), parseNumber(f[1])}
	} else if a, b, ok := strings.Cut(s, "/"); ok {
		x, _ := strconv.ParseFloat(a, 64)
		y, _ := strconv.ParseFloat(b, 64)
		n.parts, n.slash = values{x, y}, true
	} else if _, ok := fractions[r[len(r)-1]]; ok && len(r) > 1 {
		n.parts = values{parseNumber(string(r[:len(r)-1])), parseNumber(string(r[len(r)-1]))}
	}
	return n
}

// numbering is a list or step number that opens a line ("2. Zucker",
// "Schritt 2:"): an order, never an amount.
var numbering = regexp.MustCompile(`(?i)^\s*(?:\d{1,2}[.)]\s+|(?:` + alternatives(anyLanguage.stepWords, "") + `)\s+\d+\s*[.:)]?\s*)`)

// token is one piece of a line: a word in lower case, a number, or a
// clock time h:mm in minutes ("1:30").
type token struct {
	word  string
	num   *amount
	clock float64
}

func tokens(line string) []token {
	var ts []token
	for _, m := range anyLanguage.patterns().token.FindAllStringSubmatch(line, -1) {
		switch r, _ := utf8.DecodeRuneInString(m[0]); {
		case m[1] != "":
			h, _ := strconv.Atoi(m[1])
			mm, _ := strconv.Atoi(m[2])
			ts = append(ts, token{clock: float64(h*60 + mm)})
		case r >= '0' && r <= '9' || fractions[r] > 0:
			n := readNum(m[0])
			ts = append(ts, token{num: &n})
		default:
			ts = append(ts, token{word: strings.ToLower(m[0])})
		}
	}
	return ts
}

// sentOf reads text, the member's, with the table its lines read as
// (every table on a tie): each number in digits with its parts, each
// number word, an article that means one unless a unit follows, a half
// after a number, a number times a fraction word after it ("zwei
// Drittel"), and each duration: "1 Stunde 30 Minuten", "1:30 h", "1 ½
// hours" and "zwanzig Minuten" alike. A list or step number that opens a
// line is no amount.
func sentOf(text string) sentNumbers {
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		lines[i] = l[len(numbering.FindString(l)):]
	}
	lang := detectLanguage("", lines)
	re := lang.patterns()
	in := func(words []string, w string) bool {
		return w != "" && slices.ContainsFunc(words, func(x string) bool { return strings.EqualFold(strings.TrimSuffix(x, "."), w) })
	}
	var s sentNumbers
	for _, l := range lines {
		ts := tokens(l)
		word := func(i int) string {
			if i < len(ts) {
				return ts[i].word
			}
			return ""
		}
		// valueAt is the number token i says, a half after it added, and
		// the index after it.
		valueAt := func(i int) (float64, int, bool) {
			if i >= len(ts) {
				return 0, i, false
			}
			var v float64
			switch t := ts[i]; {
			case t.num != nil:
				v = t.num.v
			case lang.numberWords[t.word] > 0:
				v = lang.numberWords[t.word]
			case slices.Contains(lang.oneWords, t.word) && !re.units[word(i+1)]:
				v = 1
			default:
				return 0, i, false
			}
			i++
			for _, h := range lang.halfWords {
				ws := strings.Fields(h)
				if i+len(ws) <= len(ts) && slices.EqualFunc(ts[i:i+len(ws)], ws, func(t token, w string) bool { return t.word == w }) {
					return v + 0.5, i + len(ws), true
				}
			}
			return v, i, true
		}
		for i, t := range ts {
			if t.clock > 0 {
				s.nums = append(s.nums, math.Floor(t.clock/60), math.Mod(t.clock, 60))
				if in(lang.hourWords, word(i+1)) {
					s.minutes = append(s.minutes, t.clock)
				}
				continue
			}
			v, j, ok := valueAt(i)
			if !ok {
				continue
			}
			s.nums = append(s.nums, v)
			if t.num != nil {
				s.nums = append(s.nums, t.num.parts...)
			}
			if f := lang.numberWords[word(j)]; f > 0 && f < 1 {
				s.nums = append(s.nums, v*f)
			}
			switch {
			case in(lang.hourWords, word(j)):
				m := v * 60
				if w, k, ok := valueAt(j + 1); ok && in(lang.minuteWords, word(k)) {
					m += w
				}
				s.minutes = append(s.minutes, m)
			case in(lang.minuteWords, word(j)):
				s.minutes = append(s.minutes, v)
			}
		}
	}
	return s
}

// invents says whether line, the AI's, holds a number in digits the sent
// text lacks; a slash number is found when both its sides are.
func (s sentNumbers) invents(line string) bool {
	return slices.ContainsFunc(anyLanguage.patterns().numbers.FindAllString(line, -1), func(m string) bool {
		n := readNum(m)
		found := s.nums.has(n.v) || n.slash && s.nums.has(n.parts[0]) && s.nums.has(n.parts[1])
		return !math.IsNaN(n.v) && !found
	})
}

// hasTime says whether a time detail, in minutes, is a duration or a
// number of the sent text; nil has nothing to check.
func (s sentNumbers) hasTime(m *int) bool {
	return m == nil || s.minutes.has(float64(*m)) || s.nums.has(float64(*m))
}

// InventedItems returns the check for the items an AI wrote from sent: an
// item whose amount, name or note holds a number sent lacks is invented.
// Its fields, not its line, so a list number ("1. Milch") never counts.
func InventedItems(sent string) func(recipe.Ingredient) bool {
	s := sentOf(sent)
	return func(it recipe.Ingredient) bool {
		text := it.Name
		if it.Note != nil {
			text += " " + *it.Note
		}
		return it.Quantity != nil && !s.nums.has(*it.Quantity) || s.invents(text)
	}
}
