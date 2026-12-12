package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// jobs is how many cases ask the model at once (--jobs).
var jobs = 1

// each runs fn for the cases 0 to n-1, jobs at a time in case order, and
// prints each case's output, written to w, in case order as soon as the
// cases before it are done. It stops at the first case's error.
func each[T any](n int, fn func(i int, w io.Writer) (T, error)) ([]T, error) {
	out := make([]T, n)
	errs := make([]error, n)
	bufs := make([]bytes.Buffer, n)
	done := make([]chan struct{}, n)
	for i := range done {
		done[i] = make(chan struct{})
	}
	sem := make(chan struct{}, jobs)
	go func() {
		for i := range n {
			sem <- struct{}{}
			go func() {
				defer func() { <-sem; close(done[i]) }()
				out[i], errs[i] = fn(i, &bufs[i])
			}()
		}
	}()
	for i := range n {
		<-done[i]
		if _, err := os.Stdout.Write(bufs[i].Bytes()); err != nil {
			return nil, fmt.Errorf("print: %w", err)
		}
		if errs[i] != nil {
			return nil, errs[i]
		}
	}
	return out, nil
}

// readCases reads file: a list of cases, or an object whose "cases" are,
// so a set can carry a note beside them.
func readCases[T any](file string) ([]T, error) {
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("read cases: %w", err)
	}
	var cases []T
	if err := json.Unmarshal(raw, &cases); err == nil {
		return cases, nil
	}
	var set struct{ Cases []T }
	if err := json.Unmarshal(raw, &set); err != nil {
		return nil, fmt.Errorf("parse %s: %w", file, err)
	}
	return set.Cases, nil
}

// checks prints each check of a case's answer to w and remembers whether
// one failed.
type checks struct {
	w      io.Writer
	failed bool
}

// check prints name's mark: ok, or FAIL and why.
func (c *checks) check(name string, pass bool, why string) {
	mark := "ok"
	if !pass {
		mark, c.failed = "FAIL "+why, true
	}
	fmt.Fprintf(c.w, "check %s: %s\n", name, mark)
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// evaluate prints the model's answer to req and what the import makes of
// it, and reports whether the model answered.
func evaluate(w io.Writer, c *ai.Client, m ai.Model, req ai.Request, id string) (recipeimport.Page, bool) {
	answer, _, err := ask(w, c, m, req, id)
	// The app reads an empty answer as no recipe and a cut one as a draft.
	if err != nil && !errors.Is(err, ai.ErrEmpty) && !errors.Is(err, ai.ErrCut) {
		return recipeimport.Page{}, false
	}
	fmt.Fprintln(w, "--- import")
	p, ok := recipeimport.ReadText(answer)
	if !ok {
		fmt.Fprintln(w, "no recipe found")
		return recipeimport.Page{}, true
	}
	d := recipeimport.Build(p, nil)
	n := 0
	for _, g := range d.Recipe.IngredientGroups {
		n += len(g.Ingredients)
	}
	fmt.Fprintf(w, "title %q, %d ingredients, %d to review, %d steps\n", d.Recipe.Title, n, len(d.Review), len(d.Recipe.Steps))
	return p, true
}

// dumpDir and answersDir, when set, make ask write each request to
// <dumpDir>/<id>/ or read its answer from <answersDir>/<id>/answer.txt
// instead of asking the model, so another model can answer the same
// requests and be scored here.
var dumpDir, answersDir string

// prompts holds the ai.PromptSHA of every system prompt ask built a
// request with: what a baseline records as the prompts its set measured.
var prompts sync.Map

// promptSHAs is prompts' keys, sorted.
func promptSHAs() []string {
	var out []string
	prompts.Range(func(k, _ any) bool {
		out = append(out, k.(string))
		return true
	})
	slices.Sort(out)
	return out
}

// errDumped is ask's answer under --dump: the request is written, not sent.
var errDumped = errors.New("dumped")

// caseIDs is each case's id, its folder under --dump and --answers and its
// baseline key: the source, then its name as a slug, so a case inserted
// before it never renames it, as pageID keys a page by its file. Two cases
// with one id are refused: they would share a baseline entry.
func caseIDs[T any](source string, cases []T, name func(T) string) ([]string, error) {
	ids := make([]string, len(cases))
	for i, c := range cases {
		ids[i] = source + "/" + slug(name(c))
		if slices.Contains(ids[:i], ids[i]) {
			return nil, fmt.Errorf("two %s cases have the id %s: rename one", source, ids[i])
		}
	}
	return ids, nil
}

// pageID is a page case's id: its file name, so a page added beside it
// never moves it, or "all" for the one scan of --all. The set's name
// carries the locale and mode.
func pageID(names []string) string {
	if len(names) > 1 {
		return "pages/all"
	}
	return "pages/" + slug(names[0])
}

// slug is name in lowercase letters and digits joined by "-".
func slug(name string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(name), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }), "-")
}

// ask prints the times of the model's answer to req and the answer, and
// returns it with its total time; a kept answer (--cache) prints and
// returns as it did when the model was asked, with the time it took then.
// Under --dump or --answers it writes the request or reads the answer as
// id instead.
func ask(w io.Writer, c *ai.Client, m ai.Model, req ai.Request, id string) (string, time.Duration, error) {
	prompts.Store(ai.PromptSHA(req.System), true)
	switch {
	case dumpDir != "":
		if err := ai.WriteRequest(filepath.Join(dumpDir, id), req); err != nil {
			return "", 0, err
		}
		fmt.Fprintln(w, "dumped to", filepath.Join(dumpDir, id))
		return "", 0, errDumped
	case answersDir != "":
		b, err := os.ReadFile(filepath.Join(answersDir, id, "answer.txt"))
		if err != nil {
			fmt.Fprintf(w, "no answer: %v\n", err)
			return "", 0, fmt.Errorf("answer: %w", err)
		}
		fmt.Fprintf(w, "--- answer\n%s\n", b)
		if strings.TrimSpace(string(b)) == "" {
			return "", 0, ai.ErrEmpty
		}
		return string(b), 0, nil
	}
	var key string
	var e cached
	hit := false
	if cacheDir != "" {
		var err error
		if key, err = cacheKey(m, req); err != nil {
			return "", 0, err
		}
		if !recache {
			e, hit = readCached(key)
		}
	}
	var answer, times string
	var total time.Duration
	var err error
	if hit {
		nCached.Add(1)
		answer, total, err, times = e.Answer, time.Duration(e.Seconds*float64(time.Second)), e.err(), "cached"
	} else {
		nAsked.Add(1)
		start := time.Now()
		var first time.Duration
		answer, err = c.Stream(context.Background(), m, req, func(string) {
			if first == 0 {
				first = time.Since(start)
			}
		})
		total = time.Since(start)
		times = fmt.Sprintf("first byte: %.1f s", first.Seconds())
		if key != "" {
			if err := writeCached(key, answer, total, err); err != nil {
				return "", total, err
			}
		}
	}
	if errors.Is(err, ai.ErrCut) { // kept, as the app keeps it; each source reads it as the app does
		fmt.Fprintln(w, "cut at the length limit")
	} else if err != nil {
		fmt.Fprintf(w, "failed after %.1f s: %v\n", total.Seconds(), err)
		return "", total, err
	}
	fmt.Fprintf(w, "%s, total: %.1f s\n--- answer\n%s\n", times, total.Seconds(), answer)
	return answer, total, err
}
