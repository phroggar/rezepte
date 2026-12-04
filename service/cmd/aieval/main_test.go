package main

import (
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

func TestCheckOwn(t *testing.T) {
	two := 2
	oc := ownCase{Title: "English Breakfast", Ingredients: []string{"ei", "speck"}, Steps: &two, NoAmount: []string{"speck"}}
	read := func(answer string) recipeimport.Page {
		p, ok := recipeimport.ReadText(answer)
		if !ok {
			t.Fatalf("no recipe in %q", answer)
		}
		return p
	}
	good := read("English Breakfast\n\nZutaten\n4 Eier\nFrühstücksspeck, ein bisschen\n\nZubereitung\n1. Alles anbraten.\n2. Zusammen servieren.\n")
	if !checkOwn(oc, good) {
		t.Error("the recipe the text says fails")
	}
	// What the owner saw: invented sides, estimates and servings.
	bad := read("English Breakfast\n\nPortionen: 1\n\nZutaten\n4 Eier\n2 Speck\n2 Würstchen, geschätzt\n1 Scheibe Weißbrot\n\nZubereitung\n1. Alles braten.\n")
	if checkOwn(oc, bad) {
		t.Error("an invented recipe passes")
	}
	// What the owner saw next: a vague amount as a number, a step split.
	split := read("English Breakfast\n\nZutaten\n4 Eier\n50 g Speck\n\nZubereitung\n1. Speck in der Pfanne knusprig braten.\n2. Eier dazu braten.\n3. Servieren.\n")
	if checkOwn(oc, split) {
		t.Error("an invented amount or step passes")
	}
}

func TestCheckPage(t *testing.T) {
	pc := pageCase{Title: "Omas Apfelkuchen", NoDescription: true}
	p, _ := recipeimport.ReadText("Omas Apfelkuchen\n\nZutaten\n200 g Butter\n\nZubereitung\n1. Backen.\n")
	if !checkPage(pc, p) {
		t.Error("the page as printed fails")
	}
	p, _ = recipeimport.ReadText("Omas Apfelkuchen\nEin Kuchen mit Äpfeln auf dem Teig.\n\nZutaten\n200 g Butter\n5 Äpfel, geschätzt\n\nZubereitung\n1. Backen.\n")
	if checkPage(pc, p) {
		t.Error("an invented description or estimate passes")
	}
}
