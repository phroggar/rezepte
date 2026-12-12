package recipeimport

import (
	"slices"
	"strconv"
	"strings"

	"github.com/s-frei/rezepte/service/internal/recipe"
)

// WriteText writes in for a refine with the words of the table with tag
// lang (English's for an unknown tag), every line after its id in
// brackets, one block above the sections: "[title] …", "[description] …"
// (its paragraphs on one line), "[servings] Portionen: 4" and the other
// details (prep and cook even when empty, so the model knows them),
// ingredient lines "[i1] …" numbered across all groups and steps "[s1] …"
// numbered on their own, a step's line breaks written as spaces, so an
// answer addresses each line by id (ReadOps).
// WriteText({Title "Suppe", Servings 2, 1 l Wasser, "Kochen."}, "de") =
// "[title] Suppe\n[servings] Portionen: 2\n[prep] Vorbereitung:\n[cook] Kochzeit:\n\n" +
// "Zutaten\n[i1] 1 l Wasser\n\nZubereitung\n[s1] Kochen.".
func WriteText(in recipe.Input, lang string) string {
	l := byTag(lang)
	if l == nil {
		l = english
	}
	w, _ := PromptWordsFor(l.tag)
	comma := slices.Contains(l.decimalSeparators, ",")

	minutes := func(m *int) string {
		if m == nil {
			return ""
		}
		return strconv.Itoa(*m) + " " + w.Minutes
	}
	var head []string
	if t := collapse(in.Title); t != "" {
		head = append(head, "[title] "+t)
	}
	if d := collapse(in.Description); d != "" {
		head = append(head, "[description] "+d)
	}
	detail := func(id, key, value string) {
		if value != "" || id == "prep" || id == "cook" {
			head = append(head, strings.TrimSpace("["+id+"] "+key+": "+value))
		}
	}
	detail("servings", w.Servings, strconv.Itoa(in.Servings))
	detail("prep", w.Prep, minutes(in.PrepMinutes))
	detail("cook", w.Cook, minutes(in.CookMinutes))
	detail("tags", w.Tags, collapse(strings.Join(in.Tags, ", ")))
	detail("source", w.Source, collapse(recipe.Deref(in.SourceName)+" "+recipe.Deref(in.SourceURL)))

	blocks := []string{strings.Join(head, "\n")}

	ingredients := []string{w.Ingredients}
	n := 0
	for _, g := range in.IngredientGroups {
		// Marked like every other line, so a stored name never reads as an
		// unmarked line of the prompt's own ("My request: ...").
		if name := collapse(recipe.Deref(g.Name)); name != "" {
			ingredients = append(ingredients, groupMark+" "+name+":")
		}
		for _, i := range g.Ingredients {
			n++
			// Every field on one line: a stored line break must not forge an
			// id line or a request line in the prompt.
			name := collapse(i.Name)
			line := name
			if i.Unit != nil {
				line = collapse(*i.Unit) + " " + line
			}
			if i.Quantity != nil {
				q := strconv.FormatFloat(*i.Quantity, 'f', -1, 64)
				if comma {
					q = strings.Replace(q, ".", ",", 1)
				}
				line = q + " " + line
			}
			// A note goes after a comma, or in parentheses where a comma or
			// a closing parenthesis would split the name wrong; "()" keeps
			// such a name whole when there is no note.
			switch note := collapse(recipe.Deref(i.Note)); {
			case strings.Contains(name, ",") || strings.HasSuffix(name, ")") || strings.HasSuffix(note, ")"):
				line += " (" + note + ")"
			case note != "":
				line += ", " + note
			}
			ingredients = append(ingredients, "[i"+strconv.Itoa(n)+"] "+line)
		}
	}
	blocks = append(blocks, strings.Join(ingredients, "\n"))

	stepLines := []string{w.Steps}
	for i, s := range in.Steps { // one step, one line: a replace is the whole step
		stepLines = append(stepLines, "[s"+strconv.Itoa(i+1)+"] "+collapse(s.Text))
	}
	blocks = append(blocks, strings.Join(stepLines, "\n"))
	return strings.Join(blocks, "\n\n")
}
