package recipeimport

import (
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/s-frei/rezepte/service/internal/recipe"
)

// Cut shortens s to at most n runes, at a word boundary when one is near.
func Cut(s string, n int) (string, bool) {
	r := []rune(s)
	if len(r) <= n {
		return s, false
	}
	c := string(r[:n])
	if i := strings.LastIndexByte(c, ' '); utf8.RuneCountInString(c[:max(i, 0)]) > n/2 {
		c = c[:i]
	}
	return strings.TrimSpace(c), true
}

func cutPtr(p *string, n int) (*string, bool) {
	if p == nil {
		return nil, false
	}
	s, did := Cut(*p, n)
	return &s, did
}

// limit reads the number in a validation tag of a recipe struct field, so
// the clamp follows the schema instead of copying it:
// limit[recipe.Input]("Title", "maxLength") = 200.
func limit[T any](field, key string) int {
	f, _ := reflect.TypeFor[T]().FieldByName(field)
	n, err := strconv.Atoi(f.Tag.Get(key))
	if err != nil {
		panic("recipeimport: no " + key + " on " + field)
	}
	return n
}

// The recipe.Input maxima the clamp cuts to, read from the schema's tags.
var (
	// MaxName is the longest recipe.Ingredient name, in runes.
	MaxName        = limit[recipe.Ingredient]("Name", "maxLength")
	maxUnit        = limit[recipe.Ingredient]("Unit", "maxLength")
	maxNote        = limit[recipe.Ingredient]("Note", "maxLength")
	maxTitle       = limit[recipe.Input]("Title", "maxLength")
	maxDescription = limit[recipe.Input]("Description", "maxLength")
	minServings    = limit[recipe.Input]("Servings", "minimum")
	maxServings    = limit[recipe.Input]("Servings", "maximum")
	maxMinutes     = limit[recipe.Input]("PrepMinutes", "maximum")
	maxSourceURL   = limit[recipe.Input]("SourceURL", "maxLength")
	maxSourceName  = limit[recipe.Input]("SourceName", "maxLength")
	maxTags        = limit[recipe.Input]("Tags", "maxItems")
	maxTag         = limit[recipe.Input]("Tags", "maxLength")
	maxGroups      = limit[recipe.Input]("IngredientGroups", "maxItems")
	maxGroupName   = limit[recipe.IngredientGroup]("Name", "maxLength")
	maxIngredients = limit[recipe.IngredientGroup]("Ingredients", "maxItems")
	maxSteps       = limit[recipe.Input]("Steps", "maxItems")
	maxStep        = limit[recipe.Step]("Text", "maxLength")
)

// clampIngredient cuts name, unit and note to the recipe.Ingredient maxima
// and reports whether it cut any of them.
func clampIngredient(i recipe.Ingredient) (recipe.Ingredient, bool) {
	var name, unit, note bool
	i.Name, name = Cut(i.Name, MaxName)
	i.Unit, unit = cutPtr(i.Unit, maxUnit)
	i.Note, note = cutPtr(i.Note, maxNote)
	return i, name || unit || note
}

// clampInput cuts every field and list of in to the recipe.Input maxima and
// reports whether anything was cut. Groups beyond the last allowed merge
// into it.
func clampInput(in recipe.Input) (recipe.Input, bool) {
	cutAny := false
	c := func(s string, n int) string {
		out, did := Cut(s, n)
		cutAny = cutAny || did
		return out
	}
	in.Title = c(in.Title, maxTitle)
	in.Description = c(in.Description, maxDescription)
	in.Servings = min(max(in.Servings, minServings), maxServings)
	for _, p := range []**int{&in.PrepMinutes, &in.CookMinutes} {
		if *p != nil && **p > maxMinutes {
			v := maxMinutes
			*p, cutAny = &v, true
		}
	}
	if in.SourceURL != nil && len(*in.SourceURL) > maxSourceURL {
		in.SourceURL, cutAny = nil, true
	}
	if in.SourceName != nil {
		s := c(*in.SourceName, maxSourceName)
		in.SourceName = &s
	}
	if len(in.Tags) > maxTags {
		in.Tags, cutAny = in.Tags[:maxTags], true
	}
	if gs := in.IngredientGroups; len(gs) > maxGroups {
		last := &gs[maxGroups-1]
		for _, g := range gs[maxGroups:] {
			last.Ingredients = append(last.Ingredients, g.Ingredients...)
		}
		in.IngredientGroups, cutAny = gs[:maxGroups], true
	}
	for i := range in.IngredientGroups {
		g := &in.IngredientGroups[i]
		g.Name, _ = cutPtr(g.Name, maxGroupName)
		if len(g.Ingredients) > maxIngredients {
			g.Ingredients, cutAny = g.Ingredients[:maxIngredients], true
		}
	}
	if len(in.Steps) > maxSteps {
		in.Steps, cutAny = in.Steps[:maxSteps], true
	}
	for i := range in.Steps {
		in.Steps[i].Text = c(in.Steps[i].Text, maxStep)
	}
	return in, cutAny
}
