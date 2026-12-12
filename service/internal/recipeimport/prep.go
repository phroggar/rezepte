package recipeimport

import (
	"strings"

	"github.com/s-frei/rezepte/service/internal/recipe"
)

// PrepLine is one line of text an AI chat or a notes app wrote, with its
// Markdown taken off. Bullet says the line started with "- ", "* " or "• ";
// Line is its number in the pasted text, from 1.
type PrepLine struct {
	Text   string
	Bullet bool
	Line   int
}

// PrepLines readies pasted text for the recipe and shopping-list readers.
// Every <think>…</think> goes, its line breaks kept. When the text holds a
// fenced block, only the last block counts (an AI chat wraps its answer in
// talk, and may draft a block before its final one); its info string
// ("```text") goes. Each
// line has its whitespace collapsed and loses, in order, a bullet with its
// space, a checkbox ("[ ]", "[x]"), a "#" heading run with its space and
// "**…**" or "__…__" around the whole line. Empty lines stay as "", so
// paragraphs still split; "-5 °C" and "*optional" keep their marks.
// PrepLines("- [x] 2 l Milch") = [{"2 l Milch", true, 1}].
func PrepLines(text string) []PrepLine {
	lines := split(text)
	first := 1
	if open, end := lastBlock(lines); end >= 0 {
		lines, first = lines[open+1:end], open+2
	} else if open >= 0 {
		lines, first = lines[open+1:], open+2
	}
	out := make([]PrepLine, 0, len(lines))
	for i, l := range lines {
		p := PrepLine{Line: first + i}
		l = strings.Join(strings.Fields(l), " ")
		for _, b := range []string{"- ", "* ", "• "} {
			if rest, ok := strings.CutPrefix(l, b); ok {
				l, p.Bullet = rest, true
				break
			}
		}
		for _, c := range []string{"[ ] ", "[x] ", "[X] "} {
			l = strings.TrimPrefix(l, c)
		}
		if h := strings.TrimLeft(l, "#"); h != l && strings.HasPrefix(h, " ") {
			l = h[1:]
		}
		for _, e := range []string{"**", "__"} {
			if len(l) > 2*len(e) && strings.HasPrefix(l, e) && strings.HasSuffix(l, e) {
				l = strings.TrimSpace(l[len(e) : len(l)-len(e)])
			}
		}
		p.Text = l
		out = append(out, p)
	}
	return out
}

// OpenFence reports a last fenced block that opens and never closes.
// OpenFence("```\nCake\n1. Bake the") = true.
func OpenFence(text string) bool {
	open, end := lastBlock(split(text))
	return open >= 0 && end < 0
}

// Fenced reports a last fenced block that opens and closes.
// Fenced("Here:\n```\nMilk\n```") = true, Fenced("Milk") = false.
func Fenced(text string) bool {
	_, end := lastBlock(split(text))
	return end >= 0
}

// split is text's lines with every <think>…</think> blanked, so a draft
// a model thinks never counts and line numbers still hold.
func split(text string) []string {
	text = thinkBlock.ReplaceAllStringFunc(strings.ReplaceAll(text, "\r\n", "\n"), func(t string) string {
		return strings.Repeat("\n", strings.Count(t, "\n"))
	})
	return strings.Split(text, "\n")
}

// lastBlock returns the indexes of the lines that open and close the last
// fenced block, fences pairing up in order; -1 for none, end -1 for a
// block that never closes.
func lastBlock(lines []string) (open, end int) {
	open, end = -1, -1
	for i, l := range lines {
		switch {
		case !strings.HasPrefix(strings.TrimSpace(l), "```"):
		case open < 0 || end >= 0:
			open, end = i, -1
		default:
			end = i
		}
	}
	return open, end
}

// SplitItem splits a shopping-list line into quantity, unit, name and note
// with every language's words, like an ingredient but without a verdict: a
// list item is taken as written.
// The bool reports a name, unit or note cut to its recipe.Ingredient
// maximum, so a list import can refuse the line instead.
// SplitItem("Eier (6 Stück)") = {Name "Eier", Note "6 Stück"}, false.
func SplitItem(line string) (recipe.Ingredient, bool) {
	return splitLine(line, anyLanguage)
}
