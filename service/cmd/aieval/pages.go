package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// runPages sends each page image in dir alone, or all as one scan, and
// checks each answer against its case in pages.json.
func runPages(c *ai.Client, m ai.Model, dir, locale string, md ai.Mode, all bool) ([]outcome, error) {
	images, err := filepath.Glob(filepath.Join(dir, "*.jpg"))
	if err != nil {
		return nil, fmt.Errorf("list %s: %w", dir, err)
	}
	if len(images) == 0 {
		return nil, fmt.Errorf("no images in %s", dir)
	}
	cases, err := readPageCases(filepath.Join(dir, "pages.json"), locale)
	if err != nil {
		return nil, err
	}
	type group struct {
		images []string
		keep   bool // a keepLanguage case's scan
	}
	groups := []group{}
	if all {
		// One scan, as the app sends it; a page without a recipe is no
		// page of it.
		groups = append(groups, group{images: slices.DeleteFunc(images, func(img string) bool { return cases[filepath.Base(img)].NoRecipe })})
	} else {
		for _, img := range images {
			// An image with no case for this account is not asked: it
			// would pass unchecked.
			if _, ok := cases[filepath.Base(img)]; cases != nil && !ok {
				continue
			}
			groups = append(groups, group{images: []string{img}})
			if _, ok := cases[filepath.Base(img)+keepKey]; ok {
				groups = append(groups, group{images: []string{img}, keep: true})
			}
		}
	}
	res, err := each(len(groups), func(gi int, w io.Writer) (*outcome, error) {
		g, keep := groups[gi].images, groups[gi].keep
		names := make([]string, len(g))
		for i, img := range g {
			names[i] = filepath.Base(img)
		}
		id, key, kept := pageID(names), names[0], ""
		if keep {
			id, key, kept = id+"-keep-language", key+keepKey, ", keep language"
		}
		fmt.Fprintf(w, "== %s (%s, %s, %s%s)\n", strings.Join(names, " + "), m.ModelID, md, locale, kept)
		in := ai.Input{Mode: md, Model: m, Locale: locale, KeepLanguage: keep}
		var texts []string
		for _, img := range g {
			// Text mode sends the photos too, as the app does: they are
			// kept, not sent, and make the text read as pages.
			b, err := os.ReadFile(img)
			if err != nil {
				return nil, fmt.Errorf("read %s: %w", img, err)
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
				fmt.Fprintf(w, "%s: no recognized text at %s\n", what, txt)
				texts = nil
				break
			}
			texts = append(texts, string(b))
		}
		if md == ai.ModeText {
			if len(texts) == 0 {
				return nil, nil // skipped
			}
			in.Text = strings.Join(texts, "\n\n")
		}
		p, ok := evaluate(w, c, m, ai.ScanRequest(in), id)
		pc, checked := cases[key]
		return &outcome{id, ok && (len(g) > 1 || !checked || checkPage(w, pc, p)), checked && len(g) == 1 && pc.MustPass && (md == ai.ModePhoto || !pc.PhotoMustPass)}, nil
	})
	var out []outcome
	for _, o := range res {
		if o != nil {
			out = append(out, *o)
		}
	}
	return out, err
}

// pageCase is what a page image says, for the checks of its answer: the
// same as a member's own text, read from the page.
type pageCase struct {
	Image         string
	NoDescription bool // the page has no description, so the recipe has none
	NoRecipe      bool // the image holds no recipe, so the answer must read as none
	PhotoMustPass bool // mustPass from the photo only: its recognized text may fail
	ownCase
}

// keepKey marks a keepLanguage case's key in readPageCases' map, beside the
// image's own case.
const keepKey = " keep"

// readPageCases reads file's cases for locale, the account the answer is
// written for, keyed by image name: a case with a locale holds that
// language's stems, one without holds for every account. None without
// the file. A keepLanguage case is keyed by its image and keepKey.
func readPageCases(file, locale string) (map[string]pageCase, error) {
	cases, err := readCases[pageCase](file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := map[string]pageCase{}
	for _, c := range cases {
		if c.Locale == "" || c.Locale == locale {
			key := c.Image
			if c.KeepLanguage {
				key += keepKey
			}
			out[key] = c
		}
	}
	return out, nil
}

// checkPage prints each check of p against pc and reports whether all
// pass: no recipe for an image without one, else checkOwn's checks and no
// description the page lacks.
func checkPage(w io.Writer, pc pageCase, p recipeimport.Page) bool {
	c := checks{w: w}
	if pc.NoRecipe {
		c.check("no recipe", p.Title == "" && len(p.Groups) == 0 && len(p.Steps) == 0, fmt.Sprintf("%q", p.Title))
		return !c.failed
	}
	ok := checkOwn(w, pc.ownCase, p)
	if pc.NoDescription {
		c.check("no description", p.Description == "", fmt.Sprintf("%q", p.Description))
	}
	return ok && !c.failed
}
