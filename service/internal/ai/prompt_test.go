package ai

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/i18n"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// The embedded copy is generated from frontend/messages; a key added there
// without `mise run //service:generate` fails here, inside `mise run check`.
func TestMessagesMatchFrontend(t *testing.T) {
	files, _ := filepath.Glob("testdata/messages/*.json")
	if len(files) == 0 {
		t.Fatal("no frontend catalogs found")
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		want, err := FilterCatalog(raw)
		if err != nil {
			t.Fatal(err)
		}
		locale := strings.TrimSuffix(filepath.Base(f), ".json")
		if got := catalogs[locale]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: embedded copy is stale; run mise run //service:generate", locale)
		}
	}
}

func TestMessagesHoldOnlyPromptKeys(t *testing.T) {
	for locale, keys := range catalogs {
		if len(keys) != len(promptKeys) {
			t.Errorf("%s: %d keys, want %d", locale, len(keys), len(promptKeys))
		}
		for _, k := range promptKeys {
			if keys[k] == "" {
				t.Errorf("%s: %q missing", locale, k)
			}
		}
	}
}

// The language guard: every format, source and app language composes, every
// slot is filled, every keyword and unit the prompt names is one the
// parsers read in that language, and the example, pasted back, imports.
func TestPromptEveryLanguage(t *testing.T) {
	const howto = "see docs/memory/content/howtos/add-an-import-language.mdx"
	for _, loc := range i18n.Locales() {
		w, ok := recipeimport.PromptWordsFor(loc)
		if !ok || examples[loc] == nil || i18n.EnglishName(loc) == "" {
			t.Errorf("%s: no import table, no prompts/examples/%s.tmpl or no name in locales.json; %s", loc, loc, howto)
			continue
		}
		v := reflect.ValueOf(w)
		for i := range v.NumField() {
			if v.Field(i).IsZero() || v.Field(i).Kind() == reflect.Slice && v.Field(i).Len() == 0 {
				t.Errorf("%s: the import table gives no prompt word for %s; %s", loc, v.Type().Field(i).Name, howto)
			}
		}
		for _, pages := range []bool{false, true} {
			if p := execute(pieces, "refine", struct {
				slots
				Pages bool
			}{slotsFor(loc, FormatRecipe, false), pages}); strings.Contains(p, "<no value>") || !strings.Contains(p, "New text is in "+i18n.EnglishName(loc)) {
				t.Errorf("%s: the refine prompt leaves a slot unfilled or names no language", loc)
			}
		}
		chat, _ := recipeimport.ReadText(Instruction(loc, FormatRecipe))
		for f := range formatFiles {
			for s := range sourceFiles {
				p := Prompt(loc, f, s)
				if strings.Contains(p, "<no value>") || strings.Contains(p, "{{") {
					t.Errorf("%s, %v + %v: a slot is left unfilled", loc, f, s)
				}
				// The member's recipe stays theirs: when the app asks, the
				// model fixes what it reads but never estimates or invents.
				if strings.Contains(strings.ToLower(p), "estimat") {
					t.Errorf("%s, %v + %v: the app's prompt mentions estimating", loc, f, s)
				}
				want := []string{"Write everything in " + i18n.EnglishName(loc) + ","}
				if f == FormatRecipe {
					// The app's format and example show no tags, description
					// or source line: the eval measured a small model copying
					// them from the example into recipes that have none.
					if strings.Contains(p, w.Tags+": (") || strings.Contains(p, chat.Description) {
						t.Errorf("%s, %v: the app's prompt shows a tags line or the example's description", loc, s)
					}
					want = append(want, w.Servings+": (number)", w.Prep+": (minutes) "+w.Minutes, w.Cook+": ", w.Source+": ",
						"“"+w.Ingredients+"”", "“"+w.Steps+"”", "Units only: "+strings.Join(w.RecipeUnits, ", ")+".")
				} else {
					// The app keeps a unit the text states; the chat writes
					// amounts as bought (list_format's {{if .Chat}}).
					want = append(want, "“"+w.List+":”", "; otherwise units only: "+strings.Join(w.ListUnits, ", ")+".")
					if ins := Instruction(loc, f); !strings.Contains(ins, "Units only: "+strings.Join(w.ListUnits, ", ")+".") {
						t.Errorf("%s: the chat's list instruction lacks its units", loc)
					}
				}
				for _, s := range want {
					if !strings.Contains(p, s) {
						t.Errorf("%s, %v: the prompt lacks %q", loc, f, s)
					}
				}
			}
		}
		for _, unit := range w.RecipeUnits {
			p, _ := recipeimport.ReadText("Test\n" + w.Ingredients + "\n1 " + unit + " test\n" + w.Steps + "\n1. Mix.")
			if d := recipeimport.Build(p, nil); p.Language != loc || len(d.Recipe.IngredientGroups) != 1 ||
				d.Recipe.IngredientGroups[0].Ingredients[0].Unit == nil || *d.Recipe.IngredientGroups[0].Ingredients[0].Unit != unit {
				t.Errorf("%s: the recipe prompt allows the unit %q, which the import does not read as a %s unit; %s", loc, unit, loc, howto)
			}
		}
		for _, unit := range w.ListUnits {
			if it, err := shopping.ParseListText("1 " + unit + " test"); err != nil || it.Items[0].Unit == nil || *it.Items[0].Unit != unit {
				t.Errorf("%s: the list prompt allows the unit %q, which the list does not read as a unit; %s", loc, unit, howto)
			}
		}

		if !strings.Contains(Instruction(loc, FormatRecipe), "Estimate uncertain amounts") ||
			!strings.Contains(Instruction(loc, FormatRecipe), "one or two sentences of description") {
			t.Errorf("%s: the chat's recipe instruction no longer lets it estimate or describe", loc)
		}
		for s := range sourceFiles {
			if p := Prompt(loc, FormatRecipe, s); !strings.Contains(p, "the description, only if the input has one") || strings.Contains(p, "sentences of description") {
				t.Errorf("%s, %v: the app's prompt asks for a description the source may lack", loc, s)
			}
		}
		// A recipe without a description, as the app's prompt allows, imports.
		bare, ok := recipeimport.ReadText("Test\n\n" + w.Servings + ": 4\n\n" + w.Ingredients + "\n200 g test\n\n" + w.Steps + "\n1. Mix.")
		if d := recipeimport.Build(bare, nil).Recipe; !ok || d.Title != "Test" || d.Description != "" || d.Servings != 4 || len(d.Steps) != 1 {
			t.Errorf("%s: a recipe without a description reads as %+v", loc, d)
		}

		// The example is what the model copies: the whole instruction pasted
		// back gives a complete, clean draft and list.
		p, ok := recipeimport.ReadText(Instruction(loc, FormatRecipe))
		d := recipeimport.Build(p, nil)
		in := d.Recipe
		named, steps := 0, len(in.Steps)
		for _, g := range in.IngredientGroups {
			if g.Name != nil && *g.Name != "" && len(g.Ingredients) > 0 {
				named++
			}
		}
		if !ok || p.Language != loc || in.Title == "" || in.Description == "" || in.Servings != 4 || in.PrepMinutes == nil || in.CookMinutes == nil ||
			len(in.Tags) == 0 || in.SourceName == nil || named < 2 || steps < 3 || len(d.Review) != 0 {
			t.Errorf("%s: the recipe example reads as %+v, reviews %+v; it needs a title, a description, servings 4, prep and cook time, tags, a source, two named groups, three steps and no line to check; %s", loc, in, d.Review, howto)
		}
		ex := slotsFor(loc, FormatList, false).Example
		lt, err := shopping.ParseListText(Instruction(loc, FormatList))
		if err != nil || lt.Name == "" || len(lt.Items) != strings.Count(ex, "\n") {
			t.Errorf("%s: the list example reads as %q, %d items, %v; want a name and one item per line; %s", loc, lt.Name, len(lt.Items), err, howto)
		}
		for _, it := range lt.Items {
			if strings.Contains(it.Name, ",") || it.Quantity != nil && strings.ContainsAny(it.Name, "0123456789") {
				t.Errorf("%s: the list example's item %+v is split wrong; %s", loc, it, howto)
			}
		}
	}
}

func TestScanPromptBySource(t *testing.T) {
	own := ScanRequest(Input{Mode: ModeText, Locale: "de", Text: "4 Eier"})
	pages := ScanRequest(Input{Mode: ModeText, Locale: "de", Text: "4 Eier", Photos: []Photo{{}}})
	if own.System != Prompt("de", FormatRecipe, SourceOwnText) || pages.System != Prompt("de", FormatRecipe, SourcePages) {
		t.Error("a text without pages is not read as own text, or one with pages not as pages")
	}
}

// A scan that keeps its source's language names no target language, in
// language.tmpl or in a source's own title rule.
func TestScanPromptKeepsLanguage(t *testing.T) {
	for _, in := range []Input{
		{Mode: ModeText, Locale: "de", Text: "4 eggs", KeepLanguage: true},
		{Mode: ModePhoto, Locale: "de", Photos: []Photo{{}}, KeepLanguage: true},
	} {
		p := ScanRequest(in).System
		if !strings.Contains(p, "in the language the source is written in") || strings.Contains(p, "German") || strings.Contains(p, "translate the title") {
			t.Errorf("mode %s: the prompt names a target language or lacks the keep rule:\n%s", in.Mode, p)
		}
	}
}

func TestPromptFallsBackToEnglish(t *testing.T) {
	if Prompt("xx", FormatList, SourcePages) != Prompt("en", FormatList, SourcePages) || Prompt("en", FormatList, SourcePages) == "" {
		t.Error("unknown locale does not fall back to en")
	}
}

// The user docs show every chat instruction in full, as the card copies it.
func TestUserDocsShowTheInstructions(t *testing.T) {
	const page = "testdata/text-format.mdx"
	raw, err := os.ReadFile(page)
	if err != nil {
		t.Fatal(err)
	}
	for _, loc := range i18n.Locales() {
		for f := range formatFiles {
			if !strings.Contains(string(raw), "````text\n"+Instruction(loc, f)+"\n````") {
				t.Errorf("%s: %s does not show the %s instruction for %v as it is; paste Instruction's text there", page, loc, loc, f)
			}
		}
	}
}
