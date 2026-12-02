// Command aieval measures an OpenAI-compatible model on the recipe pages in
// internal/ai/testdata/eval: seconds to the first content byte, seconds in
// total, the answer and what the import makes of it. It is a manual tool:
//
//	mise run ai:eval -- --base-url http://box:11434/v1 --model gemma4:e4b
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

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
	flag.Parse()
	if *baseURL == "" || *model == "" || (*mode != "photo" && *mode != "text") {
		flag.Usage()
		return errors.New("--base-url and --model are required, --mode is photo or text")
	}
	images, err := filepath.Glob(filepath.Join(*dir, "*.jpg"))
	if err != nil {
		return fmt.Errorf("list %s: %w", *dir, err)
	}
	if len(images) == 0 {
		return fmt.Errorf("no images in %s", *dir)
	}
	base, err := ai.NormalizeBaseURL(*baseURL)
	if err != nil {
		return fmt.Errorf("--base-url %q: %w", *baseURL, err)
	}
	m := ai.Model{Name: "eval", BaseURL: base, Key: *key, ModelID: *model}
	c := ai.NewClient()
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
			if md == ai.ModePhoto {
				b, err := os.ReadFile(img)
				if err != nil {
					return fmt.Errorf("read %s: %w", img, err)
				}
				in.Photos = append(in.Photos, ai.Photo{Data: b, MIME: "image/jpeg"})
				continue
			}
			txt := strings.TrimSuffix(img, filepath.Ext(img)) + ".txt"
			b, err := os.ReadFile(txt)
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
		if !evaluate(c, m, ai.ScanRequest(in)) {
			failed++
		}
	}
	if failed > 0 {
		return fmt.Errorf("%d of %d requests failed", failed, len(groups))
	}
	return nil
}

// evaluate reports whether the model answered.
func evaluate(c *ai.Client, m ai.Model, req ai.Request) bool {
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
		return false
	}
	fmt.Printf("first byte: %.1f s, total: %.1f s\n--- answer\n%s\n--- import\n", first.Seconds(), total.Seconds(), answer)
	p, ok := recipeimport.ReadText(answer)
	if !ok {
		fmt.Println("no recipe found")
		return true
	}
	d := recipeimport.Build(p, nil)
	n := 0
	for _, g := range d.Recipe.IngredientGroups {
		n += len(g.Ingredients)
	}
	fmt.Printf("title %q, %d ingredients, %d to review, %d steps\n", d.Recipe.Title, n, len(d.Review), len(d.Recipe.Steps))
	return true
}
