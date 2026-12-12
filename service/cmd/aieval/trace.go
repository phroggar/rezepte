package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// runTrace sends the input of the trace folder dir with the current
// prompts, or reads its answer, and prints what the app reads from the
// answer. A trace has no expectations, so the case passes when the app
// reads something: a recipe, an item, or changes without an unreadable op.
func runTrace(c *ai.Client, m ai.Model, dir string) ([]outcome, error) {
	task, in, err := ai.ReadTrace(dir)
	if err != nil {
		return nil, err
	}
	in.Model = m
	id := filepath.Base(dir)
	w := os.Stdout
	fmt.Fprintf(w, "== trace: %s (%s, %s, %s)\n", id, task, in.Locale, m.ModelID)
	switch task {
	case "refine":
		answer, _, err := ask(w, c, m, ai.RefineRequest(in), id)
		if err != nil && !errors.Is(err, ai.ErrEmpty) {
			return []outcome{{id, false, false}}, nil
		}
		a, err := ai.ReadRefine(in, answer)
		if err != nil {
			fmt.Fprintf(w, "unreadable answer: %v\n", err)
		}
		ops, _ := answerOps(a, in.Refine.Recipe)
		fmt.Fprintf(w, "ops: %s\n", strings.Join(ops, " "))
		fmt.Fprintf(w, "hints: %s\n", strings.Join(a.Hints, "; "))
		return []outcome{{id, err == nil && a.Unreadable == 0 && strings.TrimSpace(answer) != "", false}}, nil
	case "list":
		answer, _, err := ask(w, c, m, ai.ListRequest(in.Locale, in.Text), id)
		if err != nil {
			return []outcome{{id, false, false}}, nil
		}
		lt, err := shopping.ParseListText(answer)
		if err != nil {
			fmt.Fprintf(w, "no list: %v\n", err)
		}
		for _, i := range lt.Items {
			fmt.Fprintf(w, "item: %s %s %s\n", amount(i.Quantity), recipe.Deref(i.Unit), i.Name)
		}
		return []outcome{{id, len(lt.Items) > 0, false}}, nil
	}
	p, ok := evaluate(w, c, m, ai.ScanRequest(in), id)
	return []outcome{{id, ok && p.Title != "", false}}, nil
}
