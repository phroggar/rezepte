package recipeimport_test

import (
	"os"
	"reflect"
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

func TestRecordedAIAnswersImport(t *testing.T) {
	const cake, cakeLastStep = "Lemon drizzle cake", "Pour the glaze over the warm cake."
	tests := []struct {
		file        string
		title       string
		ingredients int
		steps       int
		lastStep    string
		servings    int
	}{
		{"clean.txt", cake, 8, 3, cakeLastStep, 8},
		{"chatter.txt", cake, 8, 3, cakeLastStep, 8},
		{"nofence.txt", cake, 8, 3, cakeLastStep, 8},
		// Cut mid-line inside the steps: the two complete steps survive and
		// the cut line stays as a fragment the member finishes in the editor.
		{"truncated.txt", cake, 8, 3, "Pour the gl", 8},
		// Page 2 repeats the "Zutaten" heading and splits a step across the break.
		{"twopages.txt", "Kürbissuppe", 6, 3, "Pürieren, die Sahne einrühren und abschmecken.", 4},
		{"de-clean.txt", "Omas Apfelkuchen", 7, 4, "Bei 180 °C etwa 50 Minuten backen.", 12},
	}
	for _, tc := range tests {
		t.Run(tc.file, func(t *testing.T) {
			raw, err := os.ReadFile("testdata/ai-answers/" + tc.file)
			if err != nil {
				t.Fatal(err)
			}
			page, ok := recipeimport.ReadText(string(raw))
			if !ok {
				t.Fatal("ReadText found no recipe")
			}
			d := recipeimport.Build(page, nil)
			n := 0
			for _, g := range d.Recipe.IngredientGroups {
				n += len(g.Ingredients)
			}
			steps := d.Recipe.Steps
			if d.Recipe.Title != tc.title || n != tc.ingredients || len(steps) != tc.steps || d.Recipe.Servings != tc.servings {
				t.Fatalf("title %q, %d ingredients, %d steps, %d servings; want %q, %d, %d, %d",
					d.Recipe.Title, n, len(steps), d.Recipe.Servings, tc.title, tc.ingredients, tc.steps, tc.servings)
			}
			if got := steps[len(steps)-1].Text; got != tc.lastStep {
				t.Errorf("last step %q, want %q", got, tc.lastStep)
			}
			if len(d.Review) != 0 {
				t.Errorf("review %v, want none", d.Review)
			}
		})
	}
}

// ReadText is ReadPartial plus its verdict: on a whole answer the two read
// the same page, so the live preview and the draft never drift apart.
func TestReadTextIsReadPartialWithVerdict(t *testing.T) {
	files, err := os.ReadDir("testdata/ai-answers")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		raw, err := os.ReadFile("testdata/ai-answers/" + f.Name())
		if err != nil {
			t.Fatal(err)
		}
		page, ok := recipeimport.ReadText(string(raw))
		if partial := recipeimport.ReadPartial(string(raw)); !ok || !reflect.DeepEqual(page, partial) {
			t.Errorf("%s: ReadText = %+v, %v; ReadPartial = %+v", f.Name(), page, ok, partial)
		}
	}
}

// An answer still at its head has no recipe yet, but its head reads.
func TestReadPartialReadsTheHead(t *testing.T) {
	head := "```\nOmas Apfelkuchen\nEin saftiger Rührkuchen.\nPortionen: 12\n"
	if _, ok := recipeimport.ReadText(head); ok {
		t.Error("ReadText found a recipe in a head")
	}
	p := recipeimport.ReadPartial(head)
	if p.Title != "Omas Apfelkuchen" || p.Servings != 12 || p.Description != "Ein saftiger Rührkuchen." {
		t.Errorf("ReadPartial(head) = %+v", p)
	}
	// Chatter before the fence is no title.
	if p := recipeimport.ReadPartial("Here is the recipe from your photo:\n\n```text\nLemon drizzle cake\nA moi"); p.Title != "Lemon drizzle cake" {
		t.Errorf("ReadPartial(chatter head) title %q", p.Title)
	}
}

// The card shows servings only once the answer names them: until then the
// preview's servings are Build's default, which the draft keeps.
func TestPreviewSaysWhetherServingsWereRead(t *testing.T) {
	head := "```\nOfenkürbis mit Anis\nKürbis aus dem Ofen.\n"
	if p := recipeimport.Preview(head, nil); p.ServingsRead || p.Recipe.Servings != 4 {
		t.Errorf("before the servings line: read %v, servings %d; want false, the default 4", p.ServingsRead, p.Recipe.Servings)
	}
	if p := recipeimport.Preview(head+"\nPortionen: 2\n", nil); !p.ServingsRead || p.Recipe.Servings != 2 {
		t.Errorf("after the servings line: read %v, servings %d; want true, 2", p.ServingsRead, p.Recipe.Servings)
	}
}
