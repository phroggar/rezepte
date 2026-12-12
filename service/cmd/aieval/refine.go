package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// refineCase is a stored recipe, a member's request and the changes the
// answer must name.
type refineCase struct {
	Name     string
	Note     string              // why the case exists, for the reader; never checked
	Locale   string              // the member's account
	Lang     string              // the recipe's language, new lines must be in it; the request sends LanguageOf's, as the app does
	Recipe   string              // the recipe as import text (read with ReadText+Build)
	Request  string              // the member's note
	Pages    string              // recognized text sent as pages, if any
	Photos   []string            // images in the eval folder, sent in photo mode as the app does
	Expect   []string            // ops (see answerOps); one ending in +, ~ or - takes any number, "s+|s~" either
	Allow    []string            // ops the answer may hold but need not, such as the step that names a removed ingredient
	Texts    map[string][]string // op (as in Expect) → words its new text must hold, case aside, each in one of its lines
	Stems    []string            // words new lines must contain one of (language check)
	Absent   []string            // words no new or changed text may hold, case aside: the meat a vegetarian request takes out
	Nothing  bool                // nothing should change: the answer must read as no change
	Other    *bool               // set: the answer must (true) or must not (false) read as another recipe (otherRecipe)
	Removals *bool               // set: the answer must (true) or must not (false) read as asking for its deletes (removalsAsked)
	Hints    []string            // hint codes the answer may give (a model may send none); any other code fails
	MustPass bool                // the gate fails when the case fails in any run, whatever the baseline
}

// runRefine sends each case in dir's file as a refine and checks the
// changes the model answers.
func runRefine(c *ai.Client, m ai.Model, dir, file string) ([]outcome, error) {
	cases, err := readCases[refineCase](filepath.Join(dir, file))
	if err != nil {
		return nil, err
	}
	source := strings.TrimSuffix(file, ".json")
	ids, err := caseIDs(source, cases, func(c refineCase) string { return c.Name })
	if err != nil {
		return nil, err
	}
	type result struct {
		outcome
		total         float64
		invented      int
		failed, empty bool
	}
	res, err := each(len(cases), func(i int, w io.Writer) (result, error) {
		rc := cases[i]
		fmt.Fprintf(w, "== refine: %s (%s, %s recipe, %s)\n", rc.Name, rc.Locale, rc.Lang, m.ModelID)
		p, _ := recipeimport.ReadText(rc.Recipe)
		sent := recipeimport.Build(p, nil).Recipe
		if !strings.Contains(rc.Recipe, "\n") {
			sent.Title = rc.Recipe // a title alone, which ReadText reads as no recipe
		}
		// The recipe's language as the app detects it, "" on a tie; rc.Lang
		// is only what the case expects.
		in := ai.Input{Mode: ai.ModeText, Model: m, Locale: rc.Locale, Text: rc.Pages,
			Refine: &ai.RefineInput{Recipe: sent, Note: rc.Request, Lang: recipeimport.LanguageOf(sent)}}
		for _, name := range rc.Photos {
			b, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				return result{}, fmt.Errorf("read %s: %w", name, err)
			}
			in.Mode = ai.ModePhoto
			in.Photos = append(in.Photos, ai.Photo{Data: b, MIME: http.DetectContentType(b)})
		}
		id := ids[i]
		answer, total, err := ask(w, c, m, ai.RefineRequest(in), id)
		r := result{total: total.Seconds()}
		r.name, r.must = id, rc.MustPass
		// A cut answer never applies; an empty one is unreadable (checkRefine).
		if err != nil && !errors.Is(err, ai.ErrEmpty) {
			r.failed = true
			return r, nil
		}
		r.empty = strings.TrimSpace(answer) == ""
		r.pass, r.invented = checkRefine(w, rc, answer, in)
		return r, nil
	})
	if err != nil {
		return nil, err
	}
	var out []outcome
	passed, invented, failed, empty := 0, 0, 0, 0
	var totals []float64
	for _, r := range res {
		out = append(out, r.outcome)
		totals = append(totals, r.total)
		invented += r.invented
		passed += btoi(r.pass)
		failed += btoi(r.failed)
		empty += btoi(r.empty)
	}
	if dumpDir != "" {
		return out, nil
	}
	slices.Sort(totals)
	median := 0.0
	if len(totals) > 0 {
		median = totals[len(totals)/2]
	}
	fmt.Printf("score: %d/%d, invented ops: %d, failed: %d, empty answers: %d, median total: %.1f s\n", passed, len(cases), invented, failed, empty, median)
	return out, nil
}

// checkRefine reads answer to in as the app does (ai.ReadRefine), prints
// each check against rc and reports whether all pass and how many ops it
// invented; an unreadable op, or an answer that reads as nothing, counts
// as one.
func checkRefine(w io.Writer, rc refineCase, answer string, in ai.Input) (bool, int) {
	sent := in.Refine.Recipe
	a, err := ai.ReadRefine(in, answer)
	if err != nil {
		fmt.Fprintf(w, "unreadable answer: %v\n", err)
		a.Unreadable = 1
	}
	if strings.TrimSpace(answer) == "" { // as the app reads an empty body
		fmt.Fprintln(w, "unreadable answer: empty")
		a.Unreadable = 1
	}
	got, texts := answerOps(a, sent)
	fmt.Fprintf(w, "ops: %s\n", strings.Join(got, " "))
	c := checks{w: w}
	check := c.check
	matches := func(op, want string) bool {
		for w := range strings.SplitSeq(want, "|") {
			if op == w || strings.ContainsAny(w[len(w)-1:], "+~-") && strings.HasPrefix(op, w) {
				return true
			}
		}
		return false
	}
	var wrong []string
	for _, h := range a.Hints {
		if !slices.Contains(rc.Hints, h) {
			wrong = append(wrong, h)
		}
	}
	fmt.Fprintf(w, "hints: %s\n", strings.Join(a.Hints, "; "))
	check("the hints", len(wrong) == 0, "unexpected "+strings.Join(wrong, " "))
	flag := func(name string, want *bool, got bool) {
		if want != nil {
			check(name, got == *want, fmt.Sprintf("%v, want %v", got, *want))
		}
	}
	flag("other recipe", rc.Other, a.OtherRecipe)
	flag("removals asked", rc.Removals, a.RemovalsAsked)
	if rc.Nothing {
		check("nothing to change", len(got) == 0, strings.Join(got, " "))
		return !c.failed, len(got)
	}
	var missing, extra []string
	for _, want := range rc.Expect {
		if !slices.ContainsFunc(got, func(op string) bool { return matches(op, want) }) {
			missing = append(missing, want)
		}
	}
	for _, op := range got {
		if !slices.ContainsFunc(append(slices.Clone(rc.Expect), rc.Allow...), func(want string) bool { return matches(op, want) }) {
			extra = append(extra, op)
		}
	}
	check("expected ops", len(missing) == 0, "missing "+strings.Join(missing, " "))
	check("no invented ops", len(extra) == 0, strings.Join(extra, " "))
	if slices.Equal(rc.Expect, []string{"servings"}) {
		check("no rescale", !slices.ContainsFunc(got, func(op string) bool { return strings.HasPrefix(op, "i~") }), "an amount changed")
	}
	var short []string
	for want, words := range rc.Texts {
		var lines []string
		for op, ts := range texts {
			if matches(op, want) {
				lines = append(lines, ts...)
			}
		}
		for _, w := range words { // "40|45": either
			if !slices.ContainsFunc(lines, func(l string) bool {
				return slices.ContainsFunc(strings.Split(strings.ToLower(w), "|"), func(alt string) bool { return strings.Contains(strings.ToLower(l), alt) })
			}) {
				short = append(short, want+" "+w)
			}
		}
	}
	if len(rc.Texts) > 0 {
		slices.Sort(short)
		check("the new texts say what the request says", len(short) == 0, "no "+strings.Join(short, ", no "))
	}
	if len(rc.Absent) > 0 {
		var kept []string
		for _, ts := range texts {
			for _, l := range ts {
				if slices.ContainsFunc(rc.Absent, func(w string) bool { return strings.Contains(strings.ToLower(l), strings.ToLower(w)) }) {
					kept = append(kept, l)
				}
			}
		}
		slices.Sort(kept)
		check("no new text holds what the request takes out", len(kept) == 0, strings.Join(kept, "; "))
	}
	if len(rc.Stems) > 0 {
		var foreign []string
		for op, ts := range texts {
			if slices.Contains(recipeimport.RefineFieldIDs, op) && op != "tags" || strings.HasPrefix(op, "g+") {
				continue // a title, a number or a group's name is no line
			}
			for _, l := range ts {
				if !slices.ContainsFunc(rc.Stems, func(s string) bool { return strings.Contains(strings.ToLower(l), s) }) {
					foreign = append(foreign, l)
				}
			}
		}
		slices.Sort(foreign)
		check("new lines in the recipe's language", len(foreign) == 0, strings.Join(foreign, "; "))
	}
	// An "estimated" hint line is no estimated line.
	low := hintCode.ReplaceAllString(strings.ToLower(answer), "")
	check("nothing estimated", !slices.ContainsFunc(recipeimport.EstimatedWords(), func(w string) bool { return strings.Contains(low, w) }), "")
	return !c.failed, len(extra)
}

// hintCode is an import's hint line.
var hintCode = regexp.MustCompile(`(?m)^\s*hints:.*$`)

// answerOps names the changes of a, read against sent, in the cases' ops,
// each once: title, description, servings, prep, cook, source, tags for a
// field, i or s (ingredient or step) with + (add after), ~ (change) or -
// (remove) and the line's number in the sent recipe, g+N for a new group
// after ingredient N, and "unreadable" for every op the reader could not
// read. texts holds each op's new texts: a line, a field's new value, the
// added tags.
func answerOps(a recipeimport.RefineAnswer, sent recipe.Input) (ops []string, texts map[string][]string) {
	texts = map[string][]string{}
	add := func(op string, text ...string) {
		if !slices.Contains(ops, op) {
			ops = append(ops, op)
		}
		texts[op] = append(texts[op], text...)
	}
	f := a.Fields
	num := func(n *int) []string { return []string{strconv.Itoa(*n)} }
	if f.Title != nil {
		add("title", *f.Title)
	}
	if f.Description != nil {
		add("description", *f.Description)
	}
	if f.Servings != nil {
		add("servings", num(f.Servings)...)
	}
	if f.PrepMinutes != nil {
		add("prep", num(f.PrepMinutes)...)
	}
	if f.CookMinutes != nil {
		add("cook", num(f.CookMinutes)...)
	}
	if f.SourceName != nil {
		add("source", *f.SourceName)
	}
	if len(a.Tags) > 0 {
		add("tags")
	}
	verb := map[string]string{"add": "+", "change": "~", "delete": "-"}
	for _, r := range a.Ingredients {
		n := r.Ingredient + 1 // the row's number, 0 for a group's start
		// Group -1 is a new group before the first: no rows come before it.
		for _, g := range sent.IngredientGroups[:max(r.Group, 0)] {
			n += len(g.Ingredients)
		}
		if r.NewGroup != nil {
			add("g+"+strconv.Itoa(n), *r.NewGroup)
		}
		op := "i" + verb[r.Op] + strconv.Itoa(n)
		if r.Value != nil {
			add(op, strings.Join(strings.Fields(amount(r.Value.Quantity)+" "+recipe.Deref(r.Value.Unit)+" "+r.Value.Name), " "))
		} else {
			add(op)
		}
	}
	for _, t := range a.Tags {
		if t.Op == "add" {
			add("tags", t.Tag)
		}
	}
	for _, s := range a.Steps {
		op := "s" + verb[s.Op] + strconv.Itoa(s.Step+1)
		if s.Text != nil {
			add(op, *s.Text)
		} else {
			add(op)
		}
	}
	for range a.Unreadable {
		ops = append(ops, "unreadable")
	}
	return ops, texts
}

// amount is q as a line writes it, "" for none.
func amount(q *float64) string {
	if q == nil {
		return ""
	}
	return strconv.FormatFloat(*q, 'f', -1, 64)
}
