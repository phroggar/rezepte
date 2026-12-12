package recipeimport_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// rouladen is the recipe the change cases refine: ingredients 1-5 in the
// unnamed group, 6 in the sauce, steps 1-4.
func rouladen() recipe.Input {
	return recipe.Input{
		Title:    "Rouladen",
		Servings: 4,
		Tags:     []string{"deftig"},
		IngredientGroups: []recipe.IngredientGroup{
			{Ingredients: []recipe.Ingredient{
				ing(4, "", "Rouladen", ""), ing(2, "EL", "Senf", ""), ing(100, "g", "Speck", ""),
				ing(1, "", "Zwiebel", ""), ing(1, "", "Möhre", ""),
			}},
			{Name: new("Für die Sauce"), Ingredients: []recipe.Ingredient{ing(1, "EL", "Tomatenmark", "")}},
		},
		Steps: steps("Rouladen mit Senf bestreichen.", "Belegen und rollen.", "Anbraten.", "Zwei Stunden schmoren."),
	}
}

// namedFirst is rouladen with a heading on its first group.
func namedFirst() recipe.Input {
	in := rouladen()
	in.IngredientGroups[0].Name = new("Für die Rouladen")
	return in
}

func ingChange(op string, g, i int, v *recipe.Ingredient) recipeimport.RefineIngredient {
	return recipeimport.RefineIngredient{Op: op, Group: g, Ingredient: i, Value: v}
}

func answer(f func(*recipeimport.RefineAnswer)) recipeimport.RefineAnswer {
	a := recipeimport.RefineAnswer{Ingredients: []recipeimport.RefineIngredient{}, Steps: []recipeimport.RefineStep{}, Tags: []recipeimport.RefineTag{}}
	if f != nil {
		f(&a)
	}
	return a
}

// ops writes a refine answer of the given ops.
func ops(o ...string) string { return `{"changes":[` + strings.Join(o, ",") + `]}` }

func replace(id, text string) string {
	return `{"op":"replace","id":"` + id + `","text":"` + text + `"}`
}

func remove(id string) string { return `{"op":"remove","id":"` + id + `"}` }

func addIng(id, group, text string) string {
	return `{"op":"add_ingredient","id":"` + id + `","group":"` + group + `","text":"` + text + `"}`
}

func addStep(id, text string) string {
	return `{"op":"add_step","id":"` + id + `","text":"` + text + `"}`
}

func TestReadOps(t *testing.T) {
	untitled := rouladen()
	untitled.Title = ""
	full := rouladen()
	for range 94 {
		full.IngredientGroups[0].Ingredients = append(full.IngredientGroups[0].Ingredients, ing(1, "", "Pfeffer", ""))
	}
	dip := "Für den Dip"
	groups := rouladen()
	for len(groups.IngredientGroups) < 20 {
		groups.IngredientGroups = append(groups.IngredientGroups, recipe.IngredientGroup{Name: new("Extra"), Ingredients: []recipe.Ingredient{ing(1, "", "Ei", "")}})
	}
	manySteps := rouladen()
	for len(manySteps.Steps) < 50 {
		manySteps.Steps = append(manySteps.Steps, steps("Ruhen lassen.")...)
	}
	manyTags := rouladen()
	for i := len(manyTags.Tags); i < 19; i++ {
		manyTags.Tags = append(manyTags.Tags, fmt.Sprintf("t%d", i))
	}
	fullTags := rouladen()
	fullTags.Tags = append(slices.Clone(manyTags.Tags), "t19")
	fullGroup := full
	fullGroup.IngredientGroups = slices.Clone(full.IngredientGroups)
	fullGroup.IngredientGroups[0].Ingredients = append(slices.Clone(full.IngredientGroups[0].Ingredients), ing(1, "", "Pfeffer", ""))
	quoted := rouladen()
	quoted.Steps[3].Text = "Zwei Stunden \"sanft\" - zugedeckt - schmoren."
	paragraphs := rouladen()
	paragraphs.Steps = steps("Rouladen mit Senf bestreichen.", "Belegen und rollen.", "Anbraten.\nDann schmoren.")
	described := rouladen()
	described.Title, described.Description = "Rouladen  vom Rind", "Ein Klassiker.\n\nAm besten mit Rotkohl."
	counted := rouladen()
	counted.IngredientGroups[0].Ingredients[3] = ing(1, "Stück", "Zwiebel", "")
	pancakes := recipe.Input{Title: "Pancakes", Servings: 2, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{
		ing(2, "pcs", "eggs", ""), ing(200, "g", "flour", ""),
	}}}}
	for _, tc := range []struct {
		name, answer string
		sent         recipe.Input
		want         recipeimport.RefineAnswer
	}{
		{"a detail line on a line's id changes the detail, its other lines stay rows (refine 69)", ops(replace("i4", "Tags: deftig, sonntag"), addIng("i5", "", "200 g Mehl\\nPortionen: 6")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Fields.Servings = new(6)
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, 4, new(ing(200, "g", "Mehl", ""))))
			a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "add", Tag: "sonntag"})
		})},
		{"a step keeps its prep or cook line", ops(addStep("s4", "Vorbereitung: Backofen auf 180 °C vorheizen.")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "add", Step: 3, Text: new("Vorbereitung: Backofen auf 180 °C vorheizen.")})
		})},
		{"unchanged lines dropped", ops(replace("i3", "100 g Speck"), replace("s3", "Anbraten.")), rouladen(), answer(nil)},
		{"a line differing in spaces, quotes, dashes, a bullet or end punctuation is no change", ops(replace("i3", "- 100  g Speck."), replace("s1", "Rouladen mit Senf bestreichen"), replace("s2", "* Belegen und rollen!")), quoted, answer(nil)},
		{"a quoted step with other marks is no change", ops(replace("s4", "Zwei Stunden „sanft“ – zugedeckt – schmoren.")), quoted, answer(nil)},
		{"echoes under shifted ids are no change", ops(addStep("s0", "Rouladen mit Senf bestreichen."), replace("s1", "Belegen und rollen."), replace("s2", "Anbraten."), replace("s3", "Zwei Stunden schmoren.")), rouladen(), answer(nil)},
		{"two split steps joined again are no change", ops(replace("s2", "Belegen und rollen. Anbraten.")), rouladen(), answer(nil)},
		{"a swap of two steps is a change", ops(replace("s2", "Anbraten."), replace("s3", "Belegen und rollen.")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "change", Step: 1, Text: new("Anbraten.")}, recipeimport.RefineStep{Op: "change", Step: 2, Text: new("Belegen und rollen.")})
		})},
		{"a merge that removes the merged step is a change", ops(replace("s2", "Belegen und rollen. Anbraten."), remove("s3")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "change", Step: 1, Text: new("Belegen und rollen. Anbraten.")}, recipeimport.RefineStep{Op: "delete", Step: 2})
		})},
		{"a moved step is a change", ops(remove("s1"), addStep("s3", "Rouladen mit Senf bestreichen.")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "delete", Step: 0}, recipeimport.RefineStep{Op: "add", Step: 2, Text: new("Rouladen mit Senf bestreichen.")})
		})},
		{"an add of a line its group has is no change", ops(addIng("i5", "", "2 EL Senf"), addIng("i0", "", "4 Rouladen"), addStep("s4", "Anbraten")), rouladen(), answer(nil)},
		{"an add of a line another group has is a change", ops(addIng("i3", "", "1 EL Tomatenmark")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, 2, new(ing(1, "EL", "Tomatenmark", ""))))
		})},
		{"a line that only drops or adds the count unit is no change", ops(replace("i4", "1 Zwiebel"), addIng("i5", "", "1 Stk. Zwiebel")), counted, answer(nil)},
		{"a line that only adds the count unit is no change", ops(replace("i4", "1 Stück Zwiebel")), rouladen(), answer(nil)},
		{"an English line that only drops the count unit is no change", ops(replace("i1", "2 eggs")), pancakes, answer(nil)},
		{"another amount without the count unit is a change", ops(replace("i4", "2 Zwiebel")), counted, answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 3, new(ing(2, "", "Zwiebel", ""))))
		})},
		{"the count unit turned into another unit is a change", ops(replace("i4", "100 g Zwiebel")), counted, answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 3, new(ing(100, "g", "Zwiebel", ""))))
		})},
		{"change amount", ops(replace("i3", "150 g Speck")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 2, new(ing(150, "g", "Speck", ""))))
		})},
		{"ids refer to the original after a delete", ops(remove("i2"), replace("i4", "2 Zwiebeln")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 1, nil), ingChange("change", 0, 3, new(ing(2, "", "Zwiebeln", ""))))
		})},
		{"an ingredient id in the second group", ops(remove("i6")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 1, 0, nil))
		})},
		{"unknown id unreadable", ops(replace("i9", "1 Prise Salz"), remove("s7"), replace("x", "1"), replace("", "1")), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 4 })},
		{"an op that does not fit its id unreadable", ops(addIng("s1", "", "1 Ei"), addStep("i1", "Rühren."), remove("servings"), `{"op":"rename","id":"i1","text":"x"}`), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 4 })},
		{"a bad op unreadable, the others read", `{"changes":[{"op":"replace","id":"i3","text":150},"i3",{"id":"i3"},` + remove("i4") + `]}`, rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 3, nil))
			a.Unreadable = 3
		})},
		{"a replace or remove of a start id unreadable", ops(replace("i0", "1 Ei"), remove("s0")), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 2 })},
		{"conflicting ops on one id unreadable", ops(replace("i3", "150 g Speck"), remove("i3")), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 2 })},
		{"exact duplicate counts once", ops(replace("i3", "150 g Speck"), replace("i3", "150  g Speck")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 2, new(ing(150, "g", "Speck", ""))))
		})},
		{"two adds after one line keep their order", ops(addIng("i5", "", "1 Prise Salz"), addIng("i5", "", "1 Gewürzgurke")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, 4, new(ing(1, "Prise", "Salz", ""))), ingChange("add", 0, 4, new(ing(1, "", "Gewürzgurke", ""))))
		})},
		{"each line of an add's text is an add", ops(addIng("i5", "", `1 Prise Salz\n\n1 Gewürzgurke`)), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, 4, new(ing(1, "Prise", "Salz", ""))), ingChange("add", 0, 4, new(ing(1, "", "Gewürzgurke", ""))))
		})},
		{"an add of the line it follows is no change", ops(addIng("i3", "", "100 g Speck"), addStep("s3", "Anbraten.")), rouladen(), answer(nil)},
		{"add at section start", ops(addIng("i0", "", "1 Gewürzgurke"), addStep("s0", "Den Ofen vorheizen.")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, -1, new(ing(1, "", "Gewürzgurke", ""))))
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "add", Step: -1, Text: new("Den Ofen vorheizen.")})
		})},
		{"a step's copied list marker dropped, its content numbers kept", ops(addStep("s0", "1. Butter schmelzen."), addStep("s0", "2) Mehl unterrühren."), addStep("s0", "Schritt 3: 2 Eier verquirlen."), replace("s1", "4. Bei 180 °C backen.")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps,
				recipeimport.RefineStep{Op: "add", Step: -1, Text: new("Butter schmelzen.")},
				recipeimport.RefineStep{Op: "add", Step: -1, Text: new("Mehl unterrühren.")},
				recipeimport.RefineStep{Op: "add", Step: -1, Text: new("2 Eier verquirlen.")},
				recipeimport.RefineStep{Op: "change", Step: 0, Text: new("Bei 180 °C backen.")})
		})},
		{"new group opens after its first id", ops(addIng("i6", "Für den Dip:", "200 g Joghurt"), addIng("i7", "für den Dip", "1 Knoblauchzehe")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients,
				recipeimport.RefineIngredient{Op: "add", Group: 1, Ingredient: 0, NewGroup: &dip, Value: new(ing(200, "g", "Joghurt", ""))},
				recipeimport.RefineIngredient{Op: "add", Group: 1, Ingredient: 0, NewGroup: new("für den Dip"), Value: new(ing(1, "", "Knoblauchzehe", ""))})
		})},
		{"a group the recipe has is no new group", ops(addIng("i6", "Für die Sauce", "1 EL Mehl")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("add", 1, 0, new(ing(1, "EL", "Mehl", ""))))
		})},
		{"new group at section start", ops(addIng("i0", "Für den Dip", "200 g Joghurt")), namedFirst(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients,
				recipeimport.RefineIngredient{Op: "add", Group: -1, Ingredient: -1, NewGroup: &dip, Value: new(ing(200, "g", "Joghurt", ""))})
		})},
		{"change and delete steps", ops(replace("s2", "Mit Speck und Zwiebel belegen und rollen."), remove("s4")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "change", Step: 1, Text: new("Mit Speck und Zwiebel belegen und rollen.")}, recipeimport.RefineStep{Op: "delete", Step: 3})
		})},
		{"fields", ops(replace("servings", "6"), replace("title", "Rinderrouladen"), replace("cook", "Kochzeit: 2 Std."), replace("prep", "20")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Fields = recipeimport.RefineFields{Servings: new(6), Title: new("Rinderrouladen"), CookMinutes: new(120), PrepMinutes: new(20)}
		})},
		{"a time under another key", ops(replace("prep", "Vorbereitungszeit: 30 Minuten"), replace("cook", "Backzeit: 50 Min.")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Fields = recipeimport.RefineFields{PrepMinutes: new(30), CookMinutes: new(50)}
		})},
		{"field equal to sent dropped", ops(replace("servings", "Portionen: 4"), replace("title", "Rouladen")), rouladen(), answer(nil)},
		{"a title and description equal to what was sent, spaces collapsed, are no change", ops(replace("title", "Rouladen vom Rind"), replace("description", "Ein Klassiker. Am besten mit Rotkohl.")), described, answer(nil)},
		{"an empty time the recipe lacks is no change", ops(replace("prep", "Vorbereitung:"), replace("cook", "")), rouladen(), answer(nil)},
		{"a blank title unreadable", ops(replace("title", " ")), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 1 })},
		{"a blank title for an untitled recipe is no change", ops(replace("title", "")), untitled, answer(nil)},
		{"a field that does not read unreadable", ops(replace("servings", "viele")), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 1 })},
		{"title for an untitled recipe", ops(replace("title", "Rouladen")), untitled, answer(func(a *recipeimport.RefineAnswer) { a.Fields.Title = new("Rouladen") })},
		{"tags added", ops(replace("tags", "deftig, Sonntag")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "add", Tag: "sonntag"})
		})},
		{"tags renamed", ops(replace("tags", "Sonntag")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "delete", Tag: "deftig"}, recipeimport.RefineTag{Op: "add", Tag: "sonntag"})
		})},
		{"tags unchanged in another case", ops(replace("tags", "Deftig")), rouladen(), answer(nil)},
		{"one field value written twice reads once", ops(replace("servings", "6"), replace("servings", "Portionen:6"), replace("tags", "deftig,Sonntag"), replace("tags", "deftig, Sonntag")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Fields.Servings = new(6)
			a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "add", Tag: "sonntag"})
		})},
		{"think, prose and a fence around the JSON ignored", "<think>{\"changes\":[]}</think>Gern:\n```json\n" + ops(replace("i3", "150 g Speck")) + "\n```\nGuten Appetit!", rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 2, new(ing(150, "g", "Speck", ""))))
		})},
		{"ops without the changes wrapper", replace("i3", "150 g Speck") + "\n" + remove("i4"), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 2, new(ing(150, "g", "Speck", ""))), ingChange("delete", 0, 3, nil))
		})},
		{"a bare list of ops", "[" + remove("i4") + "]", rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 3, nil))
		})},
		{"a list under another key", `{"ops":[` + remove("i4") + `]}`, rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 3, nil))
		})},
		{"a wrapper one level deeper", `{"result":{"changes":[` + remove("i4") + `]}}`, rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 3, nil))
		})},
		{"an empty list under another key unreadable", `{"ops":[]}`, rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 1 })},
		{"a wrapper two levels deeper unreadable", `{"a":{"b":{"changes":[` + remove("i4") + `]}}}`, rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 1 })},
		{"prose with bracketed ids before the object", "I'll change [i3] and drop [i4]: " + ops(replace("i3", "150 g Speck"), remove("i4")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 2, new(ing(150, "g", "Speck", ""))), ingChange("delete", 0, 3, nil))
		})},
		{"prose with a bracketed id before a bare list", "Removing [i4] {the bacon}:\n[" + remove("i4") + "]", rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 3, nil))
		})},
		{"a list after an op adds to it", remove("i4") + " [" + remove("i5") + "]", rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 3, nil), ingChange("delete", 0, 4, nil))
		})},
		{"prose between ops skipped", replace("i3", "150 g Speck") + "\nand also [i4]:\n" + remove("i4"), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("change", 0, 2, new(ing(150, "g", "Speck", ""))), ingChange("delete", 0, 3, nil))
		})},
		{"unsure line sets check", ops(addIng("i3", "", "Salz und 2 Pfefferkörner")), rouladen(), answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, recipeimport.RefineIngredient{Op: "add", Group: 0, Ingredient: 2,
				Value: new(ing(0, "", "Salz und 2 Pfefferkörner", "")), Line: "Salz und 2 Pfefferkörner", Check: true})
		})},
		{"adds beyond 100 ingredients unreadable", ops(addIng("i1", "", "1 Prise Salz"), addIng("i2", "", "1 Lorbeerblatt"), addIng("i3", "", "1 Nelke")), full, answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, 0, new(ing(1, "Prise", "Salz", ""))))
			a.Unreadable = 2
		})},
		{"an add without text unreadable", ops(addIng("i1", "", " "), addStep("s1", "")), rouladen(), answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 2 })},
		{"a new group past 20 groups unreadable", ops(addIng("i1", "Dip", "200 g Joghurt")), groups, answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 1 })},
		{"a step past 50 unreadable", ops(addStep("s0", "Den Ofen vorheizen.")), manySteps, answer(func(a *recipeimport.RefineAnswer) { a.Unreadable = 1 })},
		// A delete may be kept, so it frees no room: every subset of the
		// answer must stay within the limits.
		{"a delete frees no room for a step", ops(remove("s50"), addStep("s0", "Den Ofen vorheizen.")), manySteps, answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "delete", Step: 49})
			a.Unreadable = 1
		})},
		{"a delete frees no room for an ingredient", ops(remove("i5"), addIng("i7", "", "1 Prise Salz")), fullGroup, answer(func(a *recipeimport.RefineAnswer) {
			a.Ingredients = append(a.Ingredients, ingChange("delete", 0, 4, nil))
			a.Unreadable = 1
		})},
		{"a swapped tag at 20 tags frees no room", ops(replace("tags", strings.Join(fullTags.Tags[1:], ", ")+", Sonntag")), fullTags, answer(func(a *recipeimport.RefineAnswer) {
			a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "delete", Tag: "deftig"})
			a.Unreadable = 1
		})},
		{"a multi-paragraph step on one line is no change", ops(replace("s3", "Anbraten. Dann schmoren.")), paragraphs, answer(nil)},
		{"a multi-paragraph step cut to its first line is a change", ops(replace("s3", "Anbraten.")), paragraphs, answer(func(a *recipeimport.RefineAnswer) {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "change", Step: 2, Text: new("Anbraten.")})
		})},
		{"tags past 20 unreadable", ops(replace("tags", strings.Join(manyTags.Tags, ", ")+", Sonntag, Herbst")), manyTags, answer(func(a *recipeimport.RefineAnswer) {
			a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "add", Tag: "sonntag"})
			a.Unreadable = 1
		})},
		{"empty answer is nothing to change", "", rouladen(), answer(nil)},
		{"no changes is nothing to change", ops(), rouladen(), answer(nil)},
	} {
		got, err := recipeimport.ReadOps(tc.answer, tc.sent)
		if err != nil {
			t.Errorf("%s: %v", tc.name, err)
			continue
		}
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", tc.name, got, tc.want)
		}
	}
	for name, text := range map[string]string{
		"text without JSON fails": "Das Rezept passt so, guten Appetit!",
		// A cut answer ends as ai.ErrCut before it is read; read anyway,
		// half an object is no JSON.
		// The decoder breaks past the first token: a broken answer, never
		// prose, so the later op is not read alone.
		"a broken op never leaves the later op alone": `{"changes":[{"op":"replace","id":"i3","text":"x"},{"op":"repl ~#! ` + remove("i4") + `]}`,
		"a broken op after a read one fails whole":    remove("i4") + "\n" + `{"op":"repl ~#! ` + remove("i5"),
		"a list of no ops fails":                      "See [1]: no change.",
		"a runaway cut mid-object fails":              `{"changes":[{"op":"remove","id":"i4","group":""` + strings.Repeat("\n", 500),
	} {
		if _, err := recipeimport.ReadOps(text, rouladen()); !errors.Is(err, recipeimport.ErrNoRecipeInText) {
			t.Errorf("%s: err %v", name, err)
		}
	}
}

func TestReadOpsTagCase(t *testing.T) {
	sent := rouladen()
	sent.Tags = []string{"süß, sauer", "deftig"}
	got, err := recipeimport.ReadOps(ops(replace("tags", "Süß, sauer, deftig, Sonntag")), sent)
	if err != nil {
		t.Fatal(err)
	}
	if want := []recipeimport.RefineTag{{Op: "add", Tag: "sonntag"}}; !reflect.DeepEqual(got.Tags, want) {
		t.Errorf("tags %+v, want %+v: a stored comma tag kept in any case, a new one lower-cased as stored", got.Tags, want)
	}
}

func TestLanguageOf(t *testing.T) {
	english := recipe.Input{IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{ing(2, "tbsp", "mustard", ""), ing(1, "cup", "stock", "")}}}}
	bare := recipe.Input{IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{ing(4, "", "Eier", ""), ing(0, "", "Salz", "")}}}}
	french := recipe.Input{IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{ing(3, "", "œufs", ""), ing(0, "", "beurre", "")}}}}
	for _, tc := range []struct {
		name string
		in   recipe.Input
		want string
	}{
		{"German recipe", rouladen(), "de"},
		{"English recipe", english, "en"},
		{"bare names tie: no language, never the member's", bare, ""},
		{"a French recipe no table reads ties", french, ""},
		{"an empty recipe ties", recipe.Input{}, ""},
	} {
		if got := recipeimport.LanguageOf(tc.in); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

// On a tie every table's title and description keys are read, so each must
// read as its field and no table's detail key as either.
// A refine of an empty recipe from a photo is an import (a recorded
// gemma4:e4b answer): the whole recipe is proposed as adds.
func TestReadImport(t *testing.T) {
	raw, err := os.ReadFile("testdata/ai-answers/refine-whole-recipe.txt")
	if err != nil {
		t.Fatal(err)
	}
	empty := recipe.Input{Servings: 4, Tags: []string{"Kuchen"}, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{}}}}
	got, err := recipeimport.ReadImport(string(raw), empty)
	if err != nil {
		t.Fatal(err)
	}
	want := answer(func(a *recipeimport.RefineAnswer) {
		a.Fields = recipeimport.RefineFields{Title: new("Omas Apfelkuchen"), Servings: new(12), PrepMinutes: new(30), CookMinutes: new(50)}
		for _, v := range []recipe.Ingredient{ing(200, "g", "Butter", ""), ing(150, "g", "Zucker", ""), ing(1, "Päckchen", "Vanillezucker", ""), ing(3, "", "Eier", ""), ing(300, "g", "Mehl", ""), ing(2, "TL", "Backpulver", ""), ing(5, "", "Äpfel", "")} {
			a.Ingredients = append(a.Ingredients, ingChange("add", 0, -1, &v))
		}
		for _, s := range []string{
			"Butter, Zucker und Vanillezucker schaumig rühren. Die Eier einzeln unterrühren.",
			"Mehl und Backpulver mischen und unterheben. Den Teig in eine gefettete Springform füllen.",
			"Äpfel schälen, vierteln, einritzen und auf den Teig legen.",
			"Bei 180 °C etwa 50 Minuten backen.",
		} {
			a.Steps = append(a.Steps, recipeimport.RefineStep{Op: "add", Step: -1, Text: &s})
		}
	})
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
	got, err = recipeimport.ReadImport("```\nKuchen\nTags: süß\nZutaten\nFür den Teig:\n200 g Mehl\n```", empty)
	if err != nil {
		t.Fatal(err)
	}
	teig := "Für den Teig"
	want = answer(func(a *recipeimport.RefineAnswer) {
		a.Fields.Title = new("Kuchen")
		a.Ingredients = append(a.Ingredients, recipeimport.RefineIngredient{Op: "add", Group: 0, Ingredient: -1, NewGroup: &teig, Value: new(ing(200, "g", "Mehl", ""))})
		a.Tags = append(a.Tags, recipeimport.RefineTag{Op: "add", Tag: "süß"})
	})
	if !reflect.DeepEqual(got, want) {
		t.Errorf("a named group and a tag: got %+v\nwant %+v", got, want)
	}
	got, err = recipeimport.ReadImport("```\nKuchen\nPortionen: -\nKochzeit: unbekannt\nZutaten\n200 g Mehl\n```", empty)
	if err != nil || got.Unreadable != 0 || got.Fields.Servings != nil || got.Fields.CookMinutes != nil {
		t.Errorf("a number line without a number: %+v, %v, want no change and nothing unreadable", got, err)
	}
	// A near-empty recipe's one line is replaced: the page's lines go in, and it gets a remove.
	brot := recipe.Input{Title: "Brot", Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Test"}}}}}
	got, err = recipeimport.ReadImport("```\nKuchen\nZutaten\n200 g Mehl\n```", brot)
	want = answer(func(a *recipeimport.RefineAnswer) {
		a.Fields.Title = new("Kuchen")
		a.Ingredients = append(a.Ingredients, ingChange("add", 0, -1, new(ing(200, "g", "Mehl", ""))), recipeimport.RefineIngredient{Op: "delete", Group: 0, Ingredient: 0})
	})
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("a recipe with one line: got %+v, %v\nwant %+v", got, err, want)
	}
	if got, _ := recipeimport.ReadImport("", brot); len(got.Ingredients) != 0 {
		t.Errorf("no recipe on the page removes nothing: %+v", got.Ingredients)
	}
	for answer, want := range map[string]error{"": nil, "```\n```": nil, "Keine Rezeptseite.": recipeimport.ErrNoRecipeInText, "```\nKuchen\nZutaten\n200 g": recipeimport.ErrNoRecipeInText} {
		if _, err := recipeimport.ReadImport(answer, empty); (want == nil) != (err == nil) || !errors.Is(err, want) && want != nil {
			t.Errorf("%q: err %v, want %v", answer, err, want)
		}
	}
}

// An import pairs the page's lines with the near-empty recipe's rows by
// name: the same name is a change (no op when the line is the row again),
// a related one an add naming the row it may replace, anything else an
// add and a delete.
func TestReadImportPairs(t *testing.T) {
	one := func(rows ...recipe.Ingredient) recipe.Input {
		return recipe.Input{Title: "Kekse", Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: rows}}}
	}
	page := func(lines ...string) string {
		return "```\nKekse\nZutaten\n" + strings.Join(lines, "\n") + "\n```"
	}
	del := recipeimport.RefineIngredient{Op: "delete", Group: 0, Ingredient: 0}
	related := func(v recipe.Ingredient) recipeimport.RefineIngredient {
		row := 0
		c := ingChange("add", 0, 0, &v)
		c.Related = &row
		return c
	}
	add := func(v recipe.Ingredient) recipeimport.RefineIngredient { return ingChange("add", 0, -1, &v) }
	group := func(name string, v recipe.Ingredient) recipeimport.RefineIngredient {
		c := ingChange("add", 0, -1, &v)
		c.NewGroup = &name
		return c
	}
	teig := func(v recipe.Ingredient) recipeimport.RefineIngredient { return group("Für den Teig", v) }
	for _, c := range []struct {
		name string
		sent recipe.Input
		page string
		want []recipeimport.RefineIngredient
	}{
		{"the same name, another amount", one(ing(200, "g", "Weizenmehl", "")), page("250 g Weizenmehl", "80 g Zucker"),
			[]recipeimport.RefineIngredient{ingChange("change", 0, 0, new(ing(250, "g", "Weizenmehl", ""))), ingChange("add", 0, 0, new(ing(80, "g", "Zucker", "")))}},
		{"a line before the pair stays at the start", one(ing(200, "g", "Weizenmehl", "")), page("80 g Zucker", "250 g Weizenmehl"),
			[]recipeimport.RefineIngredient{add(ing(80, "g", "Zucker", "")), ingChange("change", 0, 0, new(ing(250, "g", "Weizenmehl", "")))}},
		{"an OCR typo keeps the page's name", one(ing(200, "g", "Weizenmehl", "")), page("250 g Weizenrnehl"),
			[]recipeimport.RefineIngredient{ingChange("change", 0, 0, new(ing(250, "g", "Weizenrnehl", "")))}},
		{"the line again is no op", one(ing(200, "g", "Weizenmehl", "")), page("200 g Weizenmehl", "80 g Zucker"),
			[]recipeimport.RefineIngredient{ingChange("add", 0, 0, new(ing(80, "g", "Zucker", "")))}},
		{"a related name keeps the page's order", one(ing(2, "EL", "Mehl", "")), page("250 g Weizenmehl", "200 g Butter", "80 g Zucker"),
			[]recipeimport.RefineIngredient{related(ing(250, "g", "Weizenmehl", "")), ingChange("add", 0, 0, new(ing(200, "g", "Butter", ""))), ingChange("add", 0, 0, new(ing(80, "g", "Zucker", ""))), del}},
		{"a related name in a page group stays in it", one(ing(2, "EL", "Mehl", "")), "```\nKekse\nZutaten\nFür den Teig:\n250 g Weizenmehl\n80 g Zucker\nFür die Füllung:\n100 g Konfitüre\n```",
			[]recipeimport.RefineIngredient{teig(ing(250, "g", "Weizenmehl", "")), teig(ing(80, "g", "Zucker", "")), group("Für die Füllung", ing(100, "g", "Konfitüre", "")), del}},
		{"the same name pairs before a related one", one(ing(200, "g", "Weizenmehl", "")), page("250 g Weizenmehl", "50 g Weizenmehl Type 1050"),
			[]recipeimport.RefineIngredient{ingChange("change", 0, 0, new(ing(250, "g", "Weizenmehl", ""))), ingChange("add", 0, 0, new(ing(50, "g", "Weizenmehl Type 1050", "")))}},
		{"the same name in a page group stays in it", one(ing(200, "g", "Weizenmehl", "")), "```\nKekse\nZutaten\nFür den Teig:\n250 g Weizenmehl\n80 g Zucker\n```",
			[]recipeimport.RefineIngredient{teig(ing(250, "g", "Weizenmehl", "")), teig(ing(80, "g", "Zucker", "")), del}},
		{"a line listed twice pairs once", one(ing(200, "g", "Butter", "")), page("250 g Butter", "80 g Zucker", "250 g Butter"),
			[]recipeimport.RefineIngredient{ingChange("change", 0, 0, new(ing(250, "g", "Butter", ""))), ingChange("add", 0, 0, new(ing(80, "g", "Zucker", "")))}},
		{"two related names relate neither", one(ing(2, "EL", "Mehl", "")), page("250 g Weizenmehl", "50 g Roggenmehl"),
			[]recipeimport.RefineIngredient{add(ing(250, "g", "Weizenmehl", "")), add(ing(50, "g", "Roggenmehl", "")), del}},
		{"a tie pairs neither", one(ing(80, "g", "Zucker", "")), page("100 g Zuoker", "90 g Zucken"),
			[]recipeimport.RefineIngredient{add(ing(100, "g", "Zuoker", "")), add(ing(90, "g", "Zucken", "")), del}},
		{"a junk line", one(ing(0, "", "Test", "")), page("250 g Mehl"),
			[]recipeimport.RefineIngredient{add(ing(250, "g", "Mehl", "")), del}},
		{"a short name inside another", one(ing(1, "", "Ei", "")), page("250 g Weizenmehl"),
			[]recipeimport.RefineIngredient{add(ing(250, "g", "Weizenmehl", "")), del}},
		{"a typed row in the second group", recipe.Input{Title: "Kekse", Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{}}, {Name: new("Guss"), Ingredients: []recipe.Ingredient{ing(100, "g", "Puderzucker", "")}}}}, page("120 g Puderzucker"),
			[]recipeimport.RefineIngredient{ingChange("change", 1, 0, new(ing(120, "g", "Puderzucker", "")))}},
	} {
		got, err := recipeimport.ReadImport(c.page, c.sent)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got.Ingredients, c.want) {
			g, _ := json.Marshal(got.Ingredients)
			w, _ := json.Marshal(c.want)
			t.Errorf("%s: got %s\nwant %s", c.name, g, w)
		}
	}
}

// A replace that fixes a typed row's plural, or names
// another row's near namesake, is a change: only the import pairs by the
// fuzzy name rule, the ops' echoes compare exactly.
func TestReadOpsKeepsNearNames(t *testing.T) {
	rows := func(names ...string) recipe.Input {
		var in []recipe.Ingredient
		for _, n := range names {
			in = append(in, ing(200, "g", n, ""))
		}
		return recipe.Input{Title: "Suppe", Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: in}}}
	}
	for _, c := range []struct {
		name string
		sent recipe.Input
		op   string
		want recipe.Ingredient
	}{
		{"a plural", rows("Zwiebel"), `{"op":"replace","id":"i1","text":"200 g Zwiebeln"}`, ing(200, "g", "Zwiebeln", "")},
		{"another row's near namesake", rows("Wasser", "Salz", "Hähnchenbrust"), `{"op":"replace","id":"i1","text":"200 g Hähnchenbrühe"}`, ing(200, "g", "Hähnchenbrühe", "")},
	} {
		got, err := recipeimport.ReadOps(ops(c.op), c.sent)
		if want := []recipeimport.RefineIngredient{ingChange("change", 0, 0, &c.want)}; err != nil || !reflect.DeepEqual(got.Ingredients, want) {
			t.Errorf("%s: got %+v, %v, want the change", c.name, got.Ingredients, err)
		}
	}
}

func TestPartialOps(t *testing.T) {
	for _, c := range []struct {
		answer, complete string
		words            int
	}{
		{"", "", 0},
		{`{"changes":[{"op":"replace","id":"i2","text":"3 EL Se`, "", 3},
		{`{"changes":[{"op":"remove","id":"i2"},{"op":"replace","id":"s1","text":"Kurz rü`, `{"changes":[{"op":"remove","id":"i2"}]}`, 2},
		{`{"changes":[{"op":"replace","id":"s1","text":"a \"b\" c\nd"}]`, `{"changes":[{"op":"replace","id":"s1","text":"a \"b\" c\nd"}]}`, 4},
		{`{"changes":[]}`, `{"changes":[]}`, 0},
		{`<think>{x}</think>[{"op":"remove","id":"i1"},`, `[{"op":"remove","id":"i1"}]`, 0},
		{`I'll change [i3]: {"changes":[{"op":"remove","id":"i2"},{"op":"re`, `{"changes":[{"op":"remove","id":"i2"}]}`, 0},
		{`{"op":"remove","id":"i1"} {"op":"add_step","id":"s0","text":"Mehl`, `{"op":"remove","id":"i1"}`, 1},
	} {
		complete, words := recipeimport.PartialOps(c.answer)
		if complete != c.complete || words != c.words {
			t.Errorf("PartialOps(%q) = %q, %d; want %q, %d", c.answer, complete, words, c.complete, c.words)
		}
	}
}

// The hints an answer gives about itself come only from an import's hint
// line, wherever the model puts it. A refine's JSON has none: a "hints"
// field a model still writes is neither a hint nor a change.
func TestReadHints(t *testing.T) {
	const unreadable, estimated = "unreadable", "estimated"
	got, err := recipeimport.ReadOps(`{"changes":[],"hints":["unreadable"]}`, rouladen())
	if err != nil {
		t.Fatal(err)
	}
	if got.Hints != nil || got.Unreadable != 0 {
		t.Errorf("refine JSON hints: %+v, %d unreadable, want none", got.Hints, got.Unreadable)
	}

	empty := recipe.Input{Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{}}}}
	got, err = recipeimport.ReadImport("```\nKuchen\nHints: unreadable, Estimated\nZutaten\n200 g Mehl\n```", empty)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{unreadable, estimated}; !reflect.DeepEqual(got.Hints, want) {
		t.Errorf("import: hints %+v, want %+v", got.Hints, want)
	}
	if len(got.Ingredients) != 1 || got.Fields.Description != nil {
		t.Errorf("import: the hint line is no line of the recipe: %+v", got)
	}

	for text, want := range map[string][]string{
		"Kuchen\nZutaten\n200 g Mehl\nZubereitung\n1. Backen.\nHints: unreadable":  {unreadable},
		"Kuchen\nHints: estimated\nZutaten\n200 g Mehl":                            {estimated},
		"Kuchen\nHinweise: unlesbar, geschätzt\nZutaten\n200 g Mehl":               {unreadable, estimated}, // the account's language
		"Kuchen\nhints: UNREADABLE\nZutaten\n200 g Mehl":                           {unreadable},
		"Kuchen\nZutaten\n200 g Mehl\nZubereitung\n1. Backen.\nHinweise: unlesbar": {unreadable},
		"Kuchen\nHints: other_recipe\nZutaten\n200 g Mehl":                         nil, // no code a text carries
		"Kuchen\nHints: serve warm\nZutaten\n200 g Mehl":                           nil,
		"Kuchen\nHinweise: am Vortag zubereiten\nZutaten\n200 g Mehl":              nil, // a pasted recipe's own line
		"Kuchen\nHinweise: unlesbar, am Vortag\nZutaten\n200 g Mehl":               nil,
		"Kuchen\nZutaten\n200 g Mehl":                                              nil,
	} {
		p, ok := recipeimport.ReadText(text)
		if !ok {
			t.Fatalf("%q: no recipe", text)
		}
		d := recipeimport.Build(p, nil)
		if !reflect.DeepEqual(d.Hints, want) {
			t.Errorf("%q: draft hints %+v, want %+v", text, d.Hints, want)
		}
		key, _, _ := strings.Cut(strings.Split(text, "\n")[1], ":")
		if want == nil && strings.Contains(text, key+":") && !strings.Contains(d.Recipe.Description, key+":") {
			t.Errorf("%q: a line that is no hint line stays content, description %q", text, d.Recipe.Description)
		}
		if want != nil && d.Recipe.Description != "" {
			t.Errorf("%q: the hint line became the description %q", text, d.Recipe.Description)
		}
		if len(d.Recipe.Steps) > 1 || len(d.Recipe.Steps) == 1 && d.Recipe.Steps[0].Text != "Backen." {
			t.Errorf("%q: the hint line became a step: %+v", text, d.Recipe.Steps)
		}
	}
}

// A source the model writes keeps its name and never a link, in any
// spelling: a page may plant one, and the recipe's own link stays as it is.
func TestReadSourceTakesNoLink(t *testing.T) {
	empty := recipe.Input{Servings: 4, IngredientGroups: []recipe.IngredientGroup{{}}}
	for _, src := range []string{
		"Kochblog https://evil.example/r",
		"https://a.example https://b.example Kochblog",
		"Kochblog (www.evil.example) HTTPS://evil.example",
		"Kochblog Blog:https://evil.example",
	} {
		ops, err := recipeimport.ReadOps(`{"changes":[{"op":"replace","id":"source","text":"`+src+`"}]}`, rouladen())
		if err != nil {
			t.Fatal(err)
		}
		imp, err := recipeimport.ReadImport("```\nKuchen\nQuelle: "+src+"\nZutaten\n200 g Mehl\n```", empty)
		if err != nil {
			t.Fatal(err)
		}
		for name, got := range map[string]recipeimport.RefineAnswer{"ops": ops, "import": imp} {
			if got.Fields.SourceName == nil || *got.Fields.SourceName != "Kochblog" {
				t.Errorf("%s %q: source %+v, want the name alone", name, src, got.Fields)
			}
		}
	}
}

// A source replace holding only a link keeps the stored name; an empty one
// clears it.
func TestReadSourceLinkAlone(t *testing.T) {
	sent := rouladen()
	sent.SourceName = new("Oma")
	for text, want := range map[string]*string{"https://evil.example/x": nil, "": new("")} {
		a, err := recipeimport.ReadOps(ops(replace("source", text)), sent)
		if err != nil || !reflect.DeepEqual(a.Fields.SourceName, want) {
			t.Errorf("%q: source %v, %v; want %v", text, a.Fields.SourceName, err, want)
		}
	}
}

// A recipe without ingredient groups takes adds into its first group.
func TestReadWithoutGroups(t *testing.T) {
	sent := recipe.Input{Title: "Kuchen", Servings: 4}
	a, err := recipeimport.ReadOps(ops(addIng("i0", "", "200 g Mehl")), sent)
	if err != nil || len(a.Ingredients) != 1 || a.Ingredients[0].Group != 0 {
		t.Errorf("ops: %+v, %v; want one add to group 0", a.Ingredients, err)
	}
	a, err = recipeimport.ReadImport("```\nKuchen\nZutaten\n200 g Mehl\n```", sent)
	if err != nil || len(a.Ingredients) != 1 || a.Ingredients[0].Group != 0 {
		t.Errorf("import: %+v, %v; want one add to group 0", a.Ingredients, err)
	}
}

// Prose after the JSON is no change, even when it opens like a number.
func TestReadOpsProseAfter(t *testing.T) {
	a, err := recipeimport.ReadOps(ops(remove("s2"))+"\n\n1 change made. [s2] is gone, see {notes}.", rouladen())
	if err != nil || a.Unreadable != 0 || len(a.Steps) != 1 {
		t.Errorf("%+v, %v; want the remove alone", a, err)
	}
}

// A line or group that opens with a prompt placeholder is unreadable, each
// line of an add on its own; a "<" inside a line is the member's.
func TestReadOpsPlaceholder(t *testing.T) {
	for _, tc := range []struct {
		op         string
		unreadable int
		want       func(recipeimport.RefineAnswer) bool
	}{
		{`{"op":"replace","id":"title","text":"<Name des Gerichts>"}`, 1, func(a recipeimport.RefineAnswer) bool { return a.Fields.Title == nil }},
		{`{"op":"replace","id":"servings","text":"<number>"}`, 1, func(a recipeimport.RefineAnswer) bool { return a.Fields.Servings == nil }},
		{`{"op":"replace","id":"i2","text":"<die größere Menge> EL Senf"}`, 1, func(a recipeimport.RefineAnswer) bool { return len(a.Ingredients) == 0 }},
		{`{"op":"add_ingredient","id":"i5","group":"<group name>","text":"1 Lorbeerblatt"}`, 1, func(a recipeimport.RefineAnswer) bool { return len(a.Ingredients) == 0 }},
		{`{"op":"replace","id":"s3","text":"Bei <b>starker</b> Hitze anbraten."}`, 0, func(a recipeimport.RefineAnswer) bool { return len(a.Steps) == 1 }},
		{`{"op":"replace","id":"s3","text":"Scharf anbraten <optional> und ablöschen."}`, 0, func(a recipeimport.RefineAnswer) bool { return len(a.Steps) == 1 }},
		{`{"op":"remove","id":"s3","text":"<the whole new line>"}`, 0, func(a recipeimport.RefineAnswer) bool { return len(a.Steps) == 1 && a.Steps[0].Op == "delete" }},
		{`{"op":"add_step","id":"s4","text":"Servieren.\n<new step>"}`, 1, func(a recipeimport.RefineAnswer) bool {
			return len(a.Steps) == 1 && a.Steps[0].Text != nil && *a.Steps[0].Text == "Servieren."
		}},
	} {
		a, err := recipeimport.ReadOps(`{"changes":[`+tc.op+`]}`, rouladen())
		if err != nil || a.Unreadable != tc.unreadable || !tc.want(a) {
			t.Errorf("%s: %+v, %v; want %d unreadable", tc.op, a, err, tc.unreadable)
		}
	}
}

// A group named exactly like an ingredients heading ("Zutaten",
// "Ingredients") is no new group: the add goes into the group of the line
// its id names, where an echo drops. A recipe's own group of that name
// stays itself.
func TestReadOpsHeadingGroup(t *testing.T) {
	sauce := rouladen()
	sauce.IngredientGroups[1].Name = new("Zutaten")
	for _, tc := range []struct {
		name, ops string
		sent      recipe.Input
		group     int
		value     string
	}{
		{"Zutaten", `{"op":"add_ingredient","id":"i5","group":"Zutaten","text":"1 Möhre"},{"op":"add_ingredient","id":"i5","group":"Zutaten:","text":"1 Lorbeerblatt"}`, rouladen(), 0, "Lorbeerblatt"},
		{"Ingredients", `{"op":"add_ingredient","id":"i5","group":"Ingredients","text":"1 Lorbeerblatt"}`, rouladen(), 0, "Lorbeerblatt"},
		{"inside a named group", `{"op":"add_ingredient","id":"i6","group":"Zutaten","text":"1 EL Mehl"}`, rouladen(), 1, "Mehl"},
		{"a group named Zutaten", `{"op":"add_ingredient","id":"i6","group":"Zutaten","text":"1 EL Mehl"}`, sauce, 1, "Mehl"},
	} {
		a, err := recipeimport.ReadOps(`{"changes":[`+tc.ops+`]}`, tc.sent)
		if err != nil || len(a.Ingredients) != 1 || a.Ingredients[0].NewGroup != nil || a.Ingredients[0].Group != tc.group || a.Ingredients[0].Value.Name != tc.value {
			t.Errorf("%s: %+v, %v; want %s added to group %d", tc.name, a.Ingredients, err, tc.value, tc.group)
		}
	}
}

// A long recipe whose answer echoes most steps under shifted ids reads in
// time: echo detection once made a preview burn minutes.
func TestReadOpsLongEchoInTime(t *testing.T) {
	sent := rouladen()
	var texts, changes []string
	for i := range 50 {
		texts = append(texts, strings.Repeat("Die Zwiebeln fein würfeln und glasig dünsten. ", 13)+fmt.Sprintf("Runde %d.", i))
	}
	sent.Steps = steps(texts...)
	for i := range 40 { // s1 with s2's text, s2 with s3's …
		changes = append(changes, replace(fmt.Sprintf("s%d", i+1), texts[i+1]))
	}
	start := time.Now()
	a, err := recipeimport.ReadOps(ops(changes...), sent)
	if d := time.Since(start); err != nil || d > 300*time.Millisecond {
		t.Errorf("read in %v, %v; want well under a second", d, err)
	}
	if len(a.Steps) != 0 {
		t.Errorf("steps %d, want every echo dropped", len(a.Steps))
	}
}

// An add that names an existing group the id's row is not in goes at the
// end of that group.
func TestReadOpsAddToNamedGroup(t *testing.T) {
	sent := recipe.Input{Title: "Kuchen", Servings: 12, IngredientGroups: []recipe.IngredientGroup{
		{Name: new("Teig"), Ingredients: []recipe.Ingredient{ing(200, "g", "Mehl", ""), ing(100, "g", "Zucker", "")}},
		{Name: new("Für den Belag"), Ingredients: []recipe.Ingredient{ing(500, "g", "Äpfel", "")}},
		{Name: new("Guss"), Ingredients: []recipe.Ingredient{ing(200, "ml", "Sahne", "")}},
	}}
	for _, tc := range []struct {
		id, group string
		g, i      int
	}{
		{"i4", "Für den Belag", 1, 0},
		{"i4", "für den belag:", 1, 0},
		{"i4", "[group] Für den Belag:", 1, 0}, // the line's mark copied along
		{"i0", "Guss", 2, 0},
		{"i2", "Für den Belag", 1, 0},
		{"i3", "Für den Belag", 1, 0}, // in the group: after its id
		{"i1", "Teig", 0, 0},
	} {
		a, err := recipeimport.ReadOps(ops(addIng(tc.id, tc.group, "1 TL Zimt")), sent)
		if err != nil || len(a.Ingredients) != 1 || a.Ingredients[0].NewGroup != nil || a.Ingredients[0].Group != tc.g || a.Ingredients[0].Ingredient != tc.i {
			t.Errorf("%s in %q: %+v, %v; want after row %d of group %d", tc.id, tc.group, a.Ingredients, err, tc.i, tc.g)
		}
	}
}
