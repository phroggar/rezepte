// Command aieval measures an OpenAI-compatible model on the recipe pages in
// internal/ai/testdata/eval: seconds to the first content byte, seconds in
// total, the answer and what the import makes of it. With --source own it
// sends the cases in own.json there as a member's own text instead and
// checks the recipe against what each text says. It is a manual tool:
//
//	mise run ai:eval -- --base-url http://box:11434/v1 --model gemma4:e4b
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "aieval:", err)
		os.Exit(1)
	}
}

func run() error {
	baseURL := flag.String("base-url", os.Getenv("RZP_AI_URL"), "the model's OpenAI-compatible address, e.g. http://box:11434/v1")
	model := flag.String("model", os.Getenv("RZP_AI_MODEL"), "the model id, e.g. gemma4:e4b")
	key := flag.String("key", os.Getenv("RZP_AI_KEY"), "API key, if the host wants one (never printed; RZP_AI_KEY keeps it out of the shell history)")
	mode := flag.String("mode", "photo", "photo sends each image, text sends <image>.txt beside it")
	locale := flag.String("locale", "en", "language of the prompt")
	dir := flag.String("dir", "internal/ai/testdata/eval", "folder with the page images")
	all := flag.Bool("all", false, "send all images as one scan, as the app does, instead of one request per image")
	source := flag.String("source", "pages", "pages sends the page images, own sends the cases in <dir>/own.json as a member's own text")
	flag.Parse()
	if *baseURL == "" || *model == "" || (*mode != "photo" && *mode != "text") || (*source != "pages" && *source != "own") {
		flag.Usage()
		return errors.New("--base-url and --model are required, --mode is photo or text, --source pages or own")
	}
	base, err := ai.NormalizeBaseURL(*baseURL)
	if err != nil {
		return fmt.Errorf("--base-url %q: %w", *baseURL, err)
	}
	m := ai.Model{Name: "eval", BaseURL: base, Key: *key, ModelID: *model}
	c := ai.NewClient()
	if *source == "own" {
		return runOwn(c, m, filepath.Join(*dir, "own.json"))
	}
	images, err := filepath.Glob(filepath.Join(*dir, "*.jpg"))
	if err != nil {
		return fmt.Errorf("list %s: %w", *dir, err)
	}
	if len(images) == 0 {
		return fmt.Errorf("no images in %s", *dir)
	}
	md := ai.ModePhoto
	if *mode == "text" {
		md = ai.ModeText
	}
	groups := [][]string{}
	if *all {
		groups = append(groups, images) // one scan, as the app sends it
	} else {
		for _, img := range images {
			groups = append(groups, []string{img})
		}
	}
	cases, err := readPageCases(filepath.Join(*dir, "pages.json"))
	if err != nil {
		return err
	}
	failed := 0
	for _, g := range groups {
		names := make([]string, len(g))
		for i, img := range g {
			names[i] = filepath.Base(img)
		}
		fmt.Printf("== %s (%s, %s)\n", strings.Join(names, " + "), *model, *mode)
		in := ai.Input{Mode: md, Model: m, Locale: *locale}
		var texts []string
		for _, img := range g {
			// Text mode sends the photos too, as the app does: they are
			// kept, not sent, and make the text read as pages.
			b, err := os.ReadFile(img)
			if err != nil {
				return fmt.Errorf("read %s: %w", img, err)
			}
			in.Photos = append(in.Photos, ai.Photo{Data: b, MIME: "image/jpeg"})
			if md == ai.ModePhoto {
				continue
			}
			txt := strings.TrimSuffix(img, filepath.Ext(img)) + ".txt"
			b, err = os.ReadFile(txt)
			if err != nil {
				what := "skipped"
				if len(g) > 1 {
					what = "whole scan skipped"
				}
				fmt.Printf("%s: no recognized text at %s\n", what, txt)
				texts = nil
				break
			}
			texts = append(texts, string(b))
		}
		if md == ai.ModeText {
			if len(texts) == 0 {
				continue
			}
			in.Text = strings.Join(texts, "\n\n")
		}
		p, ok := evaluate(c, m, ai.ScanRequest(in))
		pc, checked := cases[names[0]]
		if !ok || len(g) == 1 && checked && !checkPage(pc, p) {
			failed++
		}
	}
	if failed > 0 {
		return fmt.Errorf("%d of %d requests failed", failed, len(groups))
	}
	return nil
}

// evaluate prints the model's answer to req and what the import makes of
// it, and reports whether the model answered.
func evaluate(c *ai.Client, m ai.Model, req ai.Request) (recipeimport.Page, bool) {
	start := time.Now()
	var first time.Duration
	answer, err := c.Stream(context.Background(), m, req, func(string) {
		if first == 0 {
			first = time.Since(start)
		}
	})
	total := time.Since(start)
	if err != nil {
		fmt.Printf("failed after %.1f s: %v\n", total.Seconds(), err)
		return recipeimport.Page{}, false
	}
	fmt.Printf("first byte: %.1f s, total: %.1f s\n--- answer\n%s\n--- import\n", first.Seconds(), total.Seconds(), answer)
	p, ok := recipeimport.ReadText(answer)
	if !ok {
		fmt.Println("no recipe found")
		return recipeimport.Page{}, true
	}
	d := recipeimport.Build(p, nil)
	n := 0
	for _, g := range d.Recipe.IngredientGroups {
		n += len(g.Ingredients)
	}
	fmt.Printf("title %q, %d ingredients, %d to review, %d steps\n", d.Recipe.Title, n, len(d.Review), len(d.Recipe.Steps))
	return p, true
}

// pageCase is what a page image says, for the checks of its answer.
type pageCase struct {
	Image         string
	Title         string // as printed, case aside; "" is not checked
	NoDescription bool   // the page has no description, so the recipe has none
}

// readPageCases reads file, keyed by image name; none without the file.
func readPageCases(file string) (map[string]pageCase, error) {
	raw, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read page cases: %w", err)
	}
	var cases []pageCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		return nil, fmt.Errorf("parse %s: %w", file, err)
	}
	out := map[string]pageCase{}
	for _, c := range cases {
		out[c.Image] = c
	}
	return out, nil
}

// checkPage prints each check of p against pc and reports whether all
// pass: the title as printed, no description the page lacks, nothing
// estimated.
func checkPage(pc pageCase, p recipeimport.Page) bool {
	ok := true
	check := func(name string, pass bool, why string) {
		mark := "ok"
		if !pass {
			mark, ok = "FAIL "+why, false
		}
		fmt.Printf("check %s: %s\n", name, mark)
	}
	if pc.Title != "" {
		check("title", strings.EqualFold(p.Title, pc.Title), fmt.Sprintf("%q, want %q", p.Title, pc.Title))
	}
	if pc.NoDescription {
		check("no description", p.Description == "", fmt.Sprintf("%q", p.Description))
	}
	var estimated []string
	for _, g := range recipeimport.Build(p, nil).Recipe.IngredientGroups {
		for _, i := range g.Ingredients {
			if i.Note != nil && (strings.Contains(strings.ToLower(*i.Note), "estimated") || strings.Contains(strings.ToLower(*i.Note), "geschätzt")) {
				estimated = append(estimated, i.Name)
			}
		}
	}
	check("nothing estimated", len(estimated) == 0, strings.Join(estimated, "; "))
	return ok
}

// ownCase is a member's own text and what the recipe may say about it.
type ownCase struct {
	Name        string
	Locale      string
	Text        string
	Title       string   // the title as the member meant it, case aside
	Ingredients []string // stems; every ingredient must start or end with one
	Servings    int      // as the text states them, 0 = not stated
	Time        bool     // the text states a time
	Steps       *int     // the instructions the text gives, one step each; omitted: at least one
	NoAmount    []string // stems the text gives no number for, which must stay without one
}

// runOwn sends each case in file as a member's own text and checks the
// recipe the model writes against it.
func runOwn(c *ai.Client, m ai.Model, file string) error {
	raw, err := os.ReadFile(file)
	if err != nil {
		return fmt.Errorf("read cases: %w", err)
	}
	var cases []ownCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		return fmt.Errorf("parse %s: %w", file, err)
	}
	failed := 0
	for _, oc := range cases {
		fmt.Printf("== own text: %s (%s, %s)\n", oc.Name, oc.Locale, m.ModelID)
		p, ok := evaluate(c, m, ai.ScanRequest(ai.Input{Mode: ai.ModeText, Model: m, Locale: oc.Locale, Text: oc.Text}))
		if !ok || !checkOwn(oc, p) {
			failed++
		}
	}
	if failed > 0 {
		return fmt.Errorf("%d of %d cases failed", failed, len(cases))
	}
	return nil
}

// checkOwn prints each check of p against oc and reports whether all pass.
func checkOwn(oc ownCase, p recipeimport.Page) bool {
	var extra []string
	for _, g := range recipeimport.Build(p, nil).Recipe.IngredientGroups {
		for _, i := range g.Ingredients {
			if !named(i.Name, oc.Ingredients) {
				extra = append(extra, i.Name)
			}
			if i.Quantity != nil && named(i.Name, oc.NoAmount) {
				extra = append(extra, i.Name+" (an amount)")
			}
			if i.Note != nil && (strings.Contains(strings.ToLower(*i.Note), "estimated") || strings.Contains(strings.ToLower(*i.Note), "geschätzt")) {
				extra = append(extra, i.Name+" (estimated)")
			}
		}
	}
	var unstated []string
	if p.Servings != oc.Servings {
		unstated = append(unstated, fmt.Sprintf("servings %d", p.Servings))
	}
	if !oc.Time && (p.PrepMinutes != nil || p.CookMinutes != nil) {
		unstated = append(unstated, "a time")
	}
	if len(p.Tags) > 0 {
		unstated = append(unstated, "tags "+strings.Join(p.Tags, ", "))
	}
	ok := true
	check := func(name string, pass bool, why string) {
		mark := "ok"
		if !pass {
			mark, ok = "FAIL "+why, false
		}
		fmt.Printf("check %s: %s\n", name, mark)
	}
	check("only its ingredients, no amount invented", len(extra) == 0, strings.Join(extra, "; "))
	check("nothing unstated", len(unstated) == 0, strings.Join(unstated, "; "))
	check("title", strings.EqualFold(p.Title, oc.Title), fmt.Sprintf("%q, want %q", p.Title, oc.Title))
	if oc.Steps == nil {
		check("steps", len(p.Steps) > 0, "none")
	} else {
		check("steps", len(p.Steps) == *oc.Steps, fmt.Sprintf("%d, want %d", len(p.Steps), *oc.Steps))
	}
	return ok
}

// named reports whether a word of name starts or ends with one of stems.
// ponytail: stems, not a dictionary; a compound such as "Weißbrot" never
// matches "ei", but a synonym the text did not use fails too.
func named(name string, stems []string) bool {
	for _, w := range strings.FieldsFunc(strings.ToLower(name), func(r rune) bool { return !unicode.IsLetter(r) }) {
		for _, s := range stems {
			if strings.HasPrefix(w, s) || strings.HasSuffix(w, s) {
				return true
			}
		}
	}
	return false
}
