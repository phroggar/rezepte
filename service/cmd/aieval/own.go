package main

import (
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// ownCase is a member's own text and what the recipe may say about it.
type ownCase struct {
	Name         string
	Locale       string
	Text         string
	Title        string             // the title as the member meant it, case aside, "|" between alternatives
	Ingredients  []string           // one entry per ingredient, its stems in the account's language ("brühe|fond"), see named
	Servings     int                // as the text states them, 0 = not stated
	Time         bool               // the text states a time it does not assign to prep or cook: any time passes
	Prep, Cook   *int               // the minutes it states; with either set, the answer must have exactly these
	StepTime     bool               // the stated times stand only in a step, so an answer may leave them there
	Steps        *int               // the instructions the text gives, one step each; omitted: at least one
	NoAmount     []string           // stems the text gives no number for, which must stay without one
	Amounts      map[string]float64 // stem → the number the text gives, in words too ("drei Zwiebeln")
	MustPass     bool               // the gate fails when the case fails in any run, whatever the baseline
	KeepLanguage bool               // the scan keeps the source's language, so the stems are the source's
}

// runOwn sends each case in file as a member's own text and checks the
// recipe the model writes against it.
func runOwn(c *ai.Client, m ai.Model, file string) ([]outcome, error) {
	cases, err := readCases[ownCase](file)
	if err != nil {
		return nil, err
	}
	ids, err := caseIDs("own", cases, func(c ownCase) string { return c.Locale + " " + c.Name })
	if err != nil {
		return nil, err
	}
	return each(len(cases), func(i int, w io.Writer) (outcome, error) {
		oc := cases[i]
		fmt.Fprintf(w, "== own text: %s (%s, %s)\n", oc.Name, oc.Locale, m.ModelID)
		id := ids[i]
		p, ok := evaluate(w, c, m, ai.ScanRequest(ai.Input{Mode: ai.ModeText, Model: m, Locale: oc.Locale, Text: oc.Text, KeepLanguage: oc.KeepLanguage}), id)
		return outcome{id, ok && checkOwn(w, oc, p), oc.MustPass}, nil
	})
}

// checkOwn prints each check of p against oc and reports whether all pass.
func checkOwn(w io.Writer, oc ownCase, p recipeimport.Page) bool {
	var extra, names []string
	for _, g := range recipeimport.Build(p, nil).Recipe.IngredientGroups {
		for _, i := range g.Ingredients {
			names = append(names, i.Name)
			if !named(i.Name, oc.Ingredients) {
				extra = append(extra, i.Name)
			}
			if i.Quantity != nil && named(i.Name, oc.NoAmount) {
				extra = append(extra, i.Name+" (an amount)")
			}
			if bad := wrongAmount(i, oc.Amounts); bad != "" {
				extra = append(extra, bad)
			}
			if i.Note != nil && slices.ContainsFunc(recipeimport.EstimatedWords(), func(w string) bool { return strings.Contains(strings.ToLower(*i.Note), w) }) {
				extra = append(extra, i.Name+" (estimated)")
			}
		}
	}
	var unstated []string
	if p.Servings != oc.Servings {
		unstated = append(unstated, fmt.Sprintf("servings %d", p.Servings))
	}
	off := func(got, want *int) bool { return minutes(got) != minutes(want) && (got != nil || !oc.StepTime) }
	switch {
	case oc.Prep != nil || oc.Cook != nil:
		if off(p.PrepMinutes, oc.Prep) || off(p.CookMinutes, oc.Cook) {
			unstated = append(unstated, fmt.Sprintf("prep %s, cook %s, want %s, %s", minutes(p.PrepMinutes), minutes(p.CookMinutes), minutes(oc.Prep), minutes(oc.Cook)))
		}
	case !oc.Time && (p.PrepMinutes != nil || p.CookMinutes != nil):
		unstated = append(unstated, "a time")
	}
	if len(p.Tags) > 0 {
		unstated = append(unstated, "tags "+strings.Join(p.Tags, ", "))
	}
	c := checks{w: w}
	check := c.check
	lost := missing(names, oc.Ingredients)
	check("every ingredient", len(lost) == 0, "missing "+strings.Join(lost, ", "))
	check("only its ingredients, no amount invented", len(extra) == 0, strings.Join(extra, "; "))
	check("nothing unstated", len(unstated) == 0, strings.Join(unstated, "; "))
	check("title", slices.ContainsFunc(strings.Split(oc.Title, "|"), func(t string) bool { return strings.EqualFold(p.Title, t) }), fmt.Sprintf("%q, want %q", p.Title, oc.Title))
	if oc.Steps == nil {
		check("steps", len(p.Steps) > 0, "none")
	} else {
		check("steps", len(p.Steps) == *oc.Steps, fmt.Sprintf("%d, want %d", len(p.Steps), *oc.Steps))
	}
	return !c.failed
}

// minutes is m as printed, "none" for nil.
func minutes(m *int) string {
	if m == nil {
		return "none"
	}
	return strconv.Itoa(*m)
}

// wrongAmount names i when amounts gives its stems numbers and i has none
// of them ("Vanillezucker" matches "zucker" and "vanill"), "" otherwise.
func wrongAmount(i recipe.Ingredient, amounts map[string]float64) string {
	var want []string
	for stem, n := range amounts {
		if named(i.Name, []string{stem}) {
			if i.Quantity != nil && *i.Quantity == n {
				return ""
			}
			want = append(want, strconv.FormatFloat(n, 'g', -1, 64))
		}
	}
	if len(want) == 0 {
		return ""
	}
	slices.Sort(want)
	return fmt.Sprintf("%s (amount, want %s)", i.Name, strings.Join(want, " or "))
}

// named reports whether name is one of stems: a stem is one word, or
// several ("baking powder") the name contains, and "|" separates a
// stem's alternatives, its inflections among them ("ei|eier"), since the
// scorer knows no language. A word is a stem, or a compound ending in one
// after at least three letters, so "Frühstücksspeck" is "speck" and
// "Olivenöl" "öl", but "Brei" is not "ei" and "Paprikapulver" not
// "paprika".
// ponytail: stems, not a dictionary; a synonym or plural the text did not
// use fails until a case lists it as an alternative.
func named(name string, stems []string) bool {
	low := strings.ToLower(name)
	words := strings.FieldsFunc(low, func(r rune) bool { return !unicode.IsLetter(r) })
	for _, s := range stems {
		for alt := range strings.SplitSeq(s, "|") {
			if strings.Contains(alt, " ") {
				if strings.Contains(low, alt) {
					return true
				}
				continue
			}
			if slices.ContainsFunc(words, func(w string) bool { return wordIs(w, alt) }) {
				return true
			}
		}
	}
	return false
}

// wordIs reports whether w is stem, or a compound ending in it.
func wordIs(w, stem string) bool {
	head, ok := strings.CutSuffix(w, stem)
	return ok && (head == "" || utf8.RuneCountInString(head) >= 3)
}

// missing names the entries of want that no name matches, each name
// taken by one entry, the longest entry first, so "Vanillezucker" is
// never also the "zucker".
func missing(names, want []string) []string {
	order := slices.Clone(want)
	slices.SortStableFunc(order, func(a, b string) int { return len(b) - len(a) })
	used := make([]bool, len(names))
	var out []string
next:
	for _, w := range order {
		for i, n := range names {
			if !used[i] && named(n, []string{w}) {
				used[i] = true
				continue next
			}
		}
		out = append(out, w)
	}
	return out
}
