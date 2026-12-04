package main

import (
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

func TestCheckOwn(t *testing.T) {
	oc := ownCase{Title: "English Breakfast", Ingredients: []string{"ei", "speck"}}
	read := func(answer string) recipeimport.Page {
		p, ok := recipeimport.ReadText(answer)
		if !ok {
			t.Fatalf("no recipe in %q", answer)
		}
		return p
	}
	good := read("English Breakfast\n\nZutaten\n4 Eier\n2 Scheiben Frühstücksspeck\n\nZubereitung\n1. Speck braten.\n2. Eier dazu braten.\n")
	if !checkOwn(oc, good) {
		t.Error("the recipe the text says fails")
	}
	// What the owner saw: invented sides, estimates and servings.
	bad := read("English Breakfast\n\nPortionen: 1\n\nZutaten\n4 Eier\n2 Speck\n2 Würstchen, geschätzt\n1 Scheibe Weißbrot\n\nZubereitung\n1. Alles braten.\n")
	if checkOwn(oc, bad) {
		t.Error("an invented recipe passes")
	}
}
