package main

import (
	"fmt"
	"io"
	"strings"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// listCase is a member's text for a shopping list and the items it names.
type listCase struct {
	Name     string
	Locale   string // the member's account; the items must be in its language
	Text     string
	Items    []string           // stems in the account's language, one per item the text names
	NoAmount []string           // stems the text gives no number for, which must stay without one
	Amounts  map[string]float64 // stem → the number the text gives, in words too, summed for a repeated item
	Units    map[string]string  // stem → the unit the text gives it, case aside ("EL"), when set
	MustPass bool               // the gate fails when the case fails in any run, whatever the baseline
}

// runList sends each case in file as a member's text for a shopping list,
// as the list write does, and checks the items the list import reads.
func runList(c *ai.Client, m ai.Model, file string) ([]outcome, error) {
	cases, err := readCases[listCase](file)
	if err != nil {
		return nil, err
	}
	ids, err := caseIDs("list", cases, func(c listCase) string { return c.Locale + " " + c.Name })
	if err != nil {
		return nil, err
	}
	failed := make([]bool, len(cases))
	out, _ := each(len(cases), func(i int, w io.Writer) (outcome, error) {
		lc := cases[i]
		fmt.Fprintf(w, "== list: %s (%s, %s)\n", lc.Name, lc.Locale, m.ModelID)
		id := ids[i]
		answer, _, err := ask(w, c, m, ai.ListRequest(lc.Locale, lc.Text), id)
		if err != nil { // a cut list never imports, as in the app
			failed[i] = true
			return outcome{id, false, lc.MustPass}, nil
		}
		lt, err := shopping.ParseListText(answer)
		if err != nil {
			fmt.Fprintf(w, "no list: %v\n", err)
		}
		return outcome{id, checkList(w, lc, lt.Items), lc.MustPass}, nil
	})
	passed, nfailed := 0, 0
	for i, o := range out {
		passed += btoi(o.pass)
		nfailed += btoi(failed[i])
	}
	if dumpDir != "" {
		return out, nil
	}
	fmt.Printf("score: %d/%d, failed: %d\n", passed, len(cases), nfailed)
	return out, nil
}

// checkList prints each check of items against lc and reports whether all
// pass: every item the text names, none it does not (an item in another
// language than the account's matches no stem), no amount it never gave.
func checkList(w io.Writer, lc listCase, items []recipe.Ingredient) bool {
	var extra, names []string
	for _, i := range items {
		names = append(names, i.Name)
	}
	lost := missing(names, lc.Items)
	for _, i := range items {
		switch {
		case !named(i.Name, lc.Items):
			extra = append(extra, i.Name)
		case i.Quantity != nil && named(i.Name, lc.NoAmount):
			extra = append(extra, i.Name+" (an amount)")
		case wrongAmount(i, lc.Amounts) != "":
			extra = append(extra, wrongAmount(i, lc.Amounts))
		case wrongUnit(i, lc.Units) != "":
			extra = append(extra, wrongUnit(i, lc.Units))
		}
	}
	c := checks{w: w}
	check := c.check
	check("every item", len(lost) == 0, "missing "+strings.Join(lost, ", "))
	check("nothing invented, in the account's language", len(extra) == 0, strings.Join(extra, "; "))
	return !c.failed
}

// wrongUnit names i when units gives one of its stems a unit and i has
// another or none ("Öl (unit ml, want EL)"), "" otherwise.
func wrongUnit(i recipe.Ingredient, units map[string]string) string {
	for stem, u := range units {
		if named(i.Name, []string{stem}) && (i.Unit == nil || !strings.EqualFold(*i.Unit, u)) {
			got := "none"
			if i.Unit != nil {
				got = *i.Unit
			}
			return fmt.Sprintf("%s (unit %s, want %s)", i.Name, got, u)
		}
	}
	return ""
}
