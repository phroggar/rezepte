package recipeimport_test

import (
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

func TestParseLine(t *testing.T) {
	for _, tc := range []struct {
		line string
		want recipe.Ingredient
		sure bool
	}{
		{"200 g Mehl", recipe.Ingredient{Quantity: new(200.0), Unit: new("g"), Name: "Mehl"}, true},
		{"200g Mehl, gesiebt", recipe.Ingredient{Quantity: new(200.0), Unit: new("g"), Name: "Mehl", Note: new("gesiebt")}, true},
		{"2 EL Olivenöl", recipe.Ingredient{Quantity: new(2.0), Unit: new("EL"), Name: "Olivenöl"}, true},
		{"1,5 l Milch", recipe.Ingredient{Quantity: new(1.5), Unit: new("l"), Name: "Milch"}, true},
		{"½ TL Salz", recipe.Ingredient{Quantity: new(0.5), Unit: new("TL"), Name: "Salz"}, true},
		{"1 1/2 cups flour", recipe.Ingredient{Quantity: new(1.5), Unit: new("cups"), Name: "flour"}, true},
		{"1 ½ cup flour", recipe.Ingredient{Quantity: new(1.5), Unit: new("cup"), Name: "flour"}, true},
		{"2 wholesome rolls", recipe.Ingredient{Quantity: new(2.0), Name: "wholesome rolls"}, true},
		{"1 awesome sauce", recipe.Ingredient{Quantity: new(1.0), Name: "awesome sauce"}, true},
		{"some salt", recipe.Ingredient{Name: "some salt"}, false},
		{"Salz (optional)", recipe.Ingredient{Name: "Salz", Note: new("optional")}, true},
		{"1½ Tassen Reis", recipe.Ingredient{Quantity: new(1.5), Unit: new("Tassen"), Name: "Reis"}, true},
		{"1–2 Knoblauchzehen", recipe.Ingredient{Quantity: new(1.0), Name: "Knoblauchzehen", Note: new("1–2")}, true},
		{"1 bis 2 Zwiebeln", recipe.Ingredient{Quantity: new(1.0), Name: "Zwiebeln", Note: new("1 bis 2")}, true},
		{"4 Eier", recipe.Ingredient{Quantity: new(4.0), Name: "Eier"}, true},
		{"2 rote Zwiebeln", recipe.Ingredient{Quantity: new(2.0), Name: "rote Zwiebeln"}, true},
		{"1 Prise Muskat", recipe.Ingredient{Quantity: new(1.0), Unit: new("Prise"), Name: "Muskat"}, true},
		{"1 Pck. Backpulver", recipe.Ingredient{Quantity: new(1.0), Unit: new("Pck."), Name: "Backpulver"}, true},
		{"3 tbsp butter (softened)", recipe.Ingredient{Quantity: new(3.0), Unit: new("tbsp"), Name: "butter", Note: new("softened")}, true},
		{"Salz", recipe.Ingredient{Name: "Salz"}, true},
		{"Salz und Pfeffer n.B.", recipe.Ingredient{Name: "Salz und Pfeffer n.B."}, false},
		{"salt to taste", recipe.Ingredient{Name: "salt to taste"}, false},
		{"Mehl (ca. 200 g)", recipe.Ingredient{Name: "Mehl (ca. 200 g)"}, false},
		{"  ", recipe.Ingredient{}, false},
	} {
		got, sure := parseAny(tc.line)
		if !equalIngredient(got, tc.want) || sure != tc.sure {
			t.Errorf("parseAny(%q) = %s, %v; want %s, %v", tc.line, show(got), sure, show(tc.want), tc.sure)
		}
	}
}

func TestParseLineClampsLengths(t *testing.T) {
	got, _ := parseAny("1 " + strings.Repeat("a", 300))
	if len([]rune(got.Name)) > 120 {
		t.Fatalf("name has %d runes", len([]rune(got.Name)))
	}
	got, _ = parseAny("1 g Mehl (" + strings.Repeat("b", 300) + ")")
	if got.Note == nil || len([]rune(*got.Note)) > 200 || got.Name != "Mehl" {
		t.Fatalf("note not clamped: %s", show(got))
	}
}

func TestSplitItem(t *testing.T) {
	for _, tc := range []struct {
		line string
		want recipe.Ingredient
	}{
		{"Eier (6 Stück)", recipe.Ingredient{Name: "Eier", Note: new("6 Stück")}},
		{"Toilettenpapier, 3-lagig", recipe.Ingredient{Name: "Toilettenpapier", Note: new("3-lagig")}},
		{"2 l Milch", recipe.Ingredient{Quantity: new(2.0), Unit: new("l"), Name: "Milch"}},
	} {
		if got, cut := recipeimport.SplitItem(tc.line); !equalIngredient(got, tc.want) || cut {
			t.Errorf("SplitItem(%q) = %s; want %s", tc.line, show(got), show(tc.want))
		}
	}
}

func parseAny(line string) (recipe.Ingredient, bool) {
	return recipeimport.ParseLineWith(line, recipeimport.AnyLanguage)
}
