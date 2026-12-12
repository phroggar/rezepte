package recipeimport_test

import (
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// Two names name the same ingredient (a page's OCR typo, a plural) or a
// related one (one holds the other), in any language; the pairs below
// are the probe of the rule and its traps.
func TestMatchNames(t *testing.T) {
	for _, c := range []struct {
		a, b          string
		same, related bool
	}{
		{"Weizenmehl", "Weizenmehl", true, false},
		{"Weizenmehl", "Weizenrnehl", true, false},
		{"Weizenmehl", "Weizenmeh1", true, false},
		{"Zucker", "Zuoker", true, false},
		{"Zwiebel", "Zwiebeln", true, true},
		{"Crème fraîche", "Creme fraiche", true, false},
		{"Mozzarella", "Mozarella", true, false},
		{"Petersilie", "Petersilic", true, false},
		{"Straße", "STRASSE", true, false},
		{"Zucker", "Zukcer", true, false}, // a swap is one edit
		{"Maße", "Masse", true, false},
		{"Weizenmehl", "Weizenmehlen", true, true}, // a length difference within the budget
		{"ΚΙΜΑΣ", "κιμάς", true, false},            // a final sigma folds
		{"pâte", "pâté", true, false},              // accepted: the marks go
		{"หมู", "หมี", false, false},               // Thai vowel signs are letters
		{"Weizenmehl", "Weizenmxyz", false, false}, // 3 edits on 10 runes
		{"Rosmarin", "Rosamrim", false, false},     // 2 edits on 8 runes
		{"Zwiebel", "Zwaebal", false, false},       // 2 edits on 7 runes
		// Under 6 runes no edit is allowed, so a short plural is at most related.
		{"onion", "onions", false, true},
		{"egg", "eggs", false, false},
		{"Ei", "Eier", false, false},
		{"Milch", "Mich", false, false},
		{"Weizenmehl Type 405", "Weizenmehl Type 1050", false, false},
		{"Farine T45", "Farine T55", false, false}, // numbers inside a word
		{"Mehl Typ405", "Mehl Typ550", false, false},
		// Known: multi-word names share one edit budget, so these pair.
		{"coconut oil", "coconut milk", true, false},
		{"Weizenmehl", "Roggenmehl", false, false},
		{"Salz", "Malz", false, false},
		{"Reis", "Mais", false, false},
		{"Birnen", "Bananen", false, false},
		{"Lauch", "Bauch", false, false},
		{"Rum", "Ruß", false, false},
		{"Speck", "Pancetta", false, false},
		{"Senf", "Sekt", false, false},
		{"Hafer", "Hefe", false, false},
		{"Rosinen", "Rosmarin", false, false},
		// Related: one holds the other at its start, its end or as a word.
		{"Mehl", "Weizenmehl", false, true},
		{"flour", "wheat flour", false, true},
		{"Zucker", "Puderzucker", false, true},
		{"sugar", "powdered sugar", false, true},
		{"sucre", "sucre glace", false, true},
		{"farine", "farine de blé", false, true},
		{"Butter", "Butterschmalz", false, true},
		{"Tomaten", "Tomatenmark", false, true},
		{"Kapern", "Kapernlake", false, true},
		{"Paprika", "Paprikapulver", false, true},
		{"Salz", "Salzbutter", false, true},
		{"Milch", "Kokosmilch", false, true},
		{"Apfel", "Apfelessig", false, true},
		{"Essig", "Apfelessig", false, true},
		{"Sahne", "Schlagsahne", false, true},
		{"Wasser", "Mineralwasser", false, true},
		// Traps: too short, or inside a word only.
		{"Ei", "Weizenmehl", false, false},
		{"Reis", "Preiselbeeren", false, false},
		{"Rum", "Rumpsteak", false, false},
		{"Öl", "Kölsch", false, false},
	} {
		for _, ab := range [][2]string{{c.a, c.b}, {c.b, c.a}} {
			if same := recipeimport.SameName(ab[0], ab[1]) >= 0; same != c.same {
				t.Errorf("SameName(%q, %q): %v, want %v", ab[0], ab[1], same, c.same)
			}
			if related := recipeimport.RelatedName(ab[0], ab[1]); related != c.related {
				t.Errorf("RelatedName(%q, %q): %v, want %v", ab[0], ab[1], related, c.related)
			}
		}
	}
	if d := recipeimport.SameName("Weizenmehl", "Weizenrnehl"); d != 2 {
		t.Errorf("Weizenrnehl: distance %d, want 2", d)
	}
}
