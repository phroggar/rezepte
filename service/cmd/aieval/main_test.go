package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

func TestCheckOwn(t *testing.T) {
	two := 2
	oc := ownCase{Title: "English Breakfast", Ingredients: []string{"ei|eier", "speck"}, Steps: &two, NoAmount: []string{"speck"}}
	read := func(answer string) recipeimport.Page {
		p, ok := recipeimport.ReadText(answer)
		if !ok {
			t.Fatalf("no recipe in %q", answer)
		}
		return p
	}
	good := read("English Breakfast\n\nZutaten\n4 Eier\nFrühstücksspeck, ein bisschen\n\nZubereitung\n1. Alles anbraten.\n2. Zusammen servieren.\n")
	if !checkOwn(os.Stdout, oc, good) {
		t.Error("the recipe the text says fails")
	}
	// What the owner saw: invented sides, estimates and servings.
	bad := read("English Breakfast\n\nPortionen: 1\n\nZutaten\n4 Eier\n2 Speck\n2 Würstchen, geschätzt\n1 Scheibe Weißbrot\n\nZubereitung\n1. Alles braten.\n")
	if checkOwn(os.Stdout, oc, bad) {
		t.Error("an invented recipe passes")
	}
	// What the owner saw next: a vague amount as a number, a step split.
	split := read("English Breakfast\n\nZutaten\n4 Eier\n50 g Speck\n\nZubereitung\n1. Speck in der Pfanne knusprig braten.\n2. Eier dazu braten.\n3. Servieren.\n")
	if checkOwn(os.Stdout, oc, split) {
		t.Error("an invented amount or step passes")
	}
	if checkOwn(os.Stdout, oc, read("English Breakfast\n\nZutaten\n4 Eier\n\nZubereitung\n1. Alles anbraten.\n2. Zusammen servieren.\n")) {
		t.Error("a missing ingredient passes")
	}
	thirty := 30
	timed := ownCase{Title: "Suppe", Ingredients: []string{"ei|eier"}, Prep: &thirty}
	if checkOwn(os.Stdout, timed, read("Suppe\n\nZutaten\n2 Eier\n\nZubereitung\n1. Kochen.\n")) {
		t.Error("a stated time left out passes")
	}
	timed.StepTime = true
	if !checkOwn(os.Stdout, timed, read("Suppe\n\nZutaten\n2 Eier\n\nZubereitung\n1. 30 Minuten kochen.\n")) {
		t.Error("a time kept in its step fails")
	}
}

func TestNamed(t *testing.T) {
	for _, tc := range []struct {
		name, stem string
		want       bool
	}{
		{"Eier", "ei|eier", true}, {"Ei", "ei|eier", true}, {"Eier", "ei", false}, {"Brei", "ei|eier", false}, {"Weißbrot", "ei", false},
		{"Frühstücksspeck", "speck", true}, {"Olivenöl", "öl", true}, {"tomatoes", "tomato|tomatoes", true},
		{"Paprikapulver", "paprika", false}, {"baking powder", "baking powder", true},
		{"Fond", "brühe|fond", true},
	} {
		if got := named(tc.name, []string{tc.stem}); got != tc.want {
			t.Errorf("named(%q, %q) = %v, want %v", tc.name, tc.stem, got, tc.want)
		}
	}
	if got := missing([]string{"Vanillezucker", "Butter"}, []string{"zucker", "vanillezucker", "butter"}); !reflect.DeepEqual(got, []string{"zucker"}) {
		t.Errorf("missing = %q, want the sugar the vanilla sugar does not stand for", got)
	}
}

func TestCheckPage(t *testing.T) {
	raw, err := os.ReadFile("../../internal/ai/testdata/eval/pages.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []pageCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, pc := range cases {
		if _, err := os.Stat("../../internal/ai/testdata/eval/" + pc.Image); err != nil {
			t.Error(err)
		}
	}
	de, err := readPageCases("../../internal/ai/testdata/eval/pages.json", "de")
	if err != nil {
		t.Fatal(err)
	}
	en, _ := readPageCases("../../internal/ai/testdata/eval/pages.json", "en")
	pc, card := de["omas-apfelkuchen.jpg"], en["omas-apfelkuchen-handschrift.jpg"]
	read := func(answer string) recipeimport.Page {
		p, _ := recipeimport.ReadText(answer)
		return p
	}
	const ingredients = "Zutaten\n200 g Butter\n150 g Zucker\n1 Päckchen Vanillezucker\n3 Eier\n300 g Mehl\n2 TL Backpulver\n5 Äpfel\n\n"
	const steps = "Zubereitung\n1. Rühren.\n2. Unterheben.\n3. Belegen.\n4. Backen.\n"
	if !checkPage(os.Stdout, pc, read("Omas Apfelkuchen\n\nPortionen: 12\nVorbereitung: 30 Min.\nKochzeit: 50 Min.\n\n"+ingredients+steps)) {
		t.Error("the page as printed fails")
	}
	if !checkPage(os.Stdout, card, read("Omas Apfelkuchen\n\nCook time: 50 min\n\nIngredients\n200 g butter\n150 g sugar\n1 packet vanilla sugar\n3 eggs\n300 g flour\n2 tsp baking powder\n5 apples\n\nMethod\n1. Bake.\n")) {
		t.Error("the card in English fails")
	}
	if checkPage(os.Stdout, card, read("Omas Apfelkuchen\n\n"+ingredients+steps)) {
		t.Error("the card in German passes in an English account")
	}
	for name, answer := range map[string]string{
		"a description": "Omas Apfelkuchen\nEin Kuchen mit Äpfeln.\n\nPortionen: 12\nVorbereitung: 30 Min.\nKochzeit: 50 Min.\n\n" + ingredients + steps,
		"a time off":    "Omas Apfelkuchen\n\nPortionen: 12\nVorbereitung: 20 Min.\nKochzeit: 50 Min.\n\n" + ingredients + steps,
		// What the audit saw on the card: invented servings and step
		// fragments as ingredients.
		"invented servings": "Omas Apfelkuchen\n\nPortionen: 1\n\n" + ingredients + steps,
		"a step fragment":   "Omas Apfelkuchen\n\n" + ingredients + "Butter, Zucker u. Vanillezucker,\nEi,\n\n" + steps,
	} {
		if checkPage(os.Stdout, de["omas-apfelkuchen-handschrift.jpg"], read(answer)) || name != "invented servings" && name != "a step fragment" && checkPage(os.Stdout, pc, read(answer)) {
			t.Errorf("%s passes", name)
		}
	}
	// A keepLanguage case stands beside the image's own, with the source's stems.
	if keep := de["banana-bread.jpg"+keepKey]; !keep.KeepLanguage || !named("bananas", keep.Ingredients) || de["banana-bread.jpg"].KeepLanguage {
		t.Error("the keep-language case of a page is not read beside its own case")
	}
	none := de["apfel-wort.jpg"]
	if !checkPage(os.Stdout, none, read("```\n```")) || checkPage(os.Stdout, none, read("Apfel\n\nZutaten\n1 kg Äpfel\n\nZubereitung\n1. Kochen.\n")) {
		t.Error("an image without a recipe is not checked as one")
	}
}

func TestSummarize(t *testing.T) {
	run := func(a, b bool) []outcome { return []outcome{{"a", a, false}, {"b", b, false}} }
	s := summarize("x", [][]outcome{run(true, false), run(true, true), run(false, true)})
	if s.PassAll != 0 || s.Worst != 1 || s.Mean != 4.0/3 || s.Cases["a"] != 2 {
		t.Errorf("a case failing one run of three counts as passing: %+v", s)
	}
	file := filepath.Join(t.TempDir(), "baseline.json")
	if err := writeBaseline(file, "x", summarize("x", [][]outcome{run(true, false), run(true, true)})); err != nil {
		t.Fatal(err)
	}
	if err := compareBaseline(file, "x", summarize("x", [][]outcome{run(true, true), run(true, true)})); err != nil {
		t.Errorf("a run up is a regression: %v", err)
	}
	if err := writeBaseline(file, "x", summarize("x", slices.Repeat([][]outcome{run(true, true)}, 5))); err != nil {
		t.Fatal(err)
	}
	blip := slices.Repeat([][]outcome{run(true, true)}, 4)
	if err := compareBaseline(file, "x", summarize("x", append(blip, run(false, true)))); err != nil {
		t.Errorf("one failed run of five is a regression: %v", err)
	}
	// Two cases, five runs: the margin is 2 of 10 predicted passes.
	if err := compareBaseline(file, "x", summarize("x", append(blip[:3], run(false, true), run(true, false)))); err != nil {
		t.Errorf("two passes fewer, within the margin, is a regression: %v", err)
	}
	if err := compareBaseline(file, "x", summarize("x", append(blip[:2], run(false, true), run(false, true), run(false, true)))); err == nil {
		t.Error("three passes fewer, past the margin, is no regression")
	}
	// A held-out set is only reported: neither its drop nor a missing
	// entry fails.
	if err := writeBaseline(file, "refine-heldout", summarize("x", slices.Repeat([][]outcome{run(true, true)}, 5))); err != nil {
		t.Fatal(err)
	}
	if err := compareBaseline(file, "refine-heldout", summarize("x", slices.Repeat([][]outcome{run(false, false)}, 5))); err != nil {
		t.Errorf("a held-out drop fails the gate: %v", err)
	}
	if err := compareBaseline(file, "other-heldout", summarize("x", blip)); err != nil {
		t.Errorf("a held-out set without a baseline fails the gate: %v", err)
	}
}

// A written baseline keeps the prompts its set measured; a run with other
// prompts, or against a baseline that names none, warns and still passes.
func TestBaselinePrompts(t *testing.T) {
	file := filepath.Join(t.TempDir(), "baseline.json")
	s := summarize("x", [][]outcome{{{"a", true, false}}})
	s.Prompts = []string{ai.PromptSHA("old prompt")}
	if err := writeBaseline(file, "x", s); err != nil {
		t.Fatal(err)
	}
	all, err := readBaseline(file)
	if err != nil || !slices.Equal(all["x"].Prompts, s.Prompts) {
		t.Fatalf("baseline prompts = %v (%v), want %v", all["x"].Prompts, err, s.Prompts)
	}
	if n := promptNote("x", s.Prompts, s.Prompts); n != "" {
		t.Errorf("same prompts warn: %q", n)
	}
	now := []string{ai.PromptSHA("new prompt")}
	if n := promptNote("x", s.Prompts, now); !strings.Contains(n, "WARNING") || !strings.Contains(n, "x baseline") || !strings.Contains(n, now[0]) {
		t.Errorf("changed prompts warn %q", n)
	}
	if n := promptNote("x", nil, now); !strings.Contains(n, "unknown") {
		t.Errorf("a baseline without prompts warns %q", n)
	}
	s.Prompts = now
	if err := compareBaseline(file, "x", s); err != nil {
		t.Errorf("changed prompts fail the gate: %v", err)
	}
}

// The gate pairs the cases both runs measured and fails on their total,
// never on one case's drop; a new case counts for neither side.
func TestAggregateGate(t *testing.T) {
	runOf := func(fail ...string) []outcome {
		var out []outcome
		for i := range 40 {
			name := fmt.Sprintf("c%02d", i)
			out = append(out, outcome{name, !slices.Contains(fail, name), false})
		}
		return out
	}
	file := filepath.Join(t.TempDir(), "baseline.json")
	if err := writeBaseline(file, "x", summarize("x", slices.Repeat([][]outcome{runOf()}, 5))); err != nil {
		t.Fatal(err)
	}
	// 40 cases × 5 runs: the margin is 10 passes.
	if m := margin(40, 5); m != 10 {
		t.Errorf("margin(40, 5) = %v, want 10", m)
	}
	oneCase := slices.Repeat([][]outcome{runOf("c01")}, 5) // 5/5 → 0/5, 5 passes fewer
	if err := compareBaseline(file, "x", summarize("x", oneCase)); err != nil {
		t.Errorf("one case lost in a set of 40 fails the gate: %v", err)
	}
	many := slices.Repeat([][]outcome{runOf("c01", "c02", "c03")}, 5) // 15 fewer
	if err := compareBaseline(file, "x", summarize("x", many)); err == nil {
		t.Error("three cases lost in every run pass the gate")
	}
	extra := runOf()
	extra = append(extra, outcome{"new", false, false})
	if err := compareBaseline(file, "x", summarize("x", slices.Repeat([][]outcome{extra}, 5))); err != nil {
		t.Errorf("a new failing case fails the gate: %v", err)
	}
	// A held-out set prints counts, never a case's name.
	if err := writeBaseline(file, "refine-heldout", summarize("x", slices.Repeat([][]outcome{runOf()}, 5))); err != nil {
		t.Fatal(err)
	}
	r, w, _ := os.Pipe()
	stdout := os.Stdout
	os.Stdout = w
	heldout := summarize("refine-heldout", slices.Repeat([][]outcome{append(runOf("c01"), outcome{"new", false, false})}, 5))
	err := compareBaseline(file, "refine-heldout", heldout)
	knownFailing("refine-heldout", heldout)
	os.Stdout = stdout
	_ = w.Close()
	printed, _ := io.ReadAll(r)
	if err != nil || strings.Contains(string(printed), "c01") || strings.Contains(string(printed), "new case") ||
		!strings.Contains(string(printed), "held-out cases: 1 down, 0 up, 1 new") || !strings.Contains(string(printed), "held-out cases failing every run: 2") {
		t.Errorf("held-out compare: %v, printed\n%s\nwant counts only", err, printed)
	}
}

func TestEach(t *testing.T) {
	jobs = 3
	defer func() { jobs = 1 }()
	var mu sync.Mutex
	running, most := 0, 0
	got, err := each(12, func(i int, w io.Writer) (int, error) {
		mu.Lock()
		running++
		most = max(most, running)
		mu.Unlock()
		time.Sleep(time.Duration(12-i) * time.Millisecond) // later cases finish first
		mu.Lock()
		running--
		mu.Unlock()
		return i, nil
	})
	if err != nil || !slices.Equal(got, []int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}) || most != 3 {
		t.Errorf("each: %v, %v, %d at once, want case order and 3 at once", got, err, most)
	}
}

func TestAnswerOps(t *testing.T) {
	p, _ := recipeimport.ReadText("Rouladen\n\nZutaten\n4 Rouladen\n2 EL Senf\nSauce:\n1 EL Mehl\n\nZubereitung\n1. Rollen.\n2. Schmoren.")
	sent := recipeimport.Build(p, nil).Recipe
	for _, tc := range []struct {
		answer string
		ops    []string
		texts  map[string][]string
	}{
		{`{"changes":[{"op":"replace","id":"i2","text":"3 EL Butterschmalz"},{"op":"add_ingredient","id":"i2","group":"","text":"1 Schuss Rotwein"},{"op":"remove","id":"i3"},{"op":"replace","id":"servings","text":"6"}]}`,
			[]string{"servings", "i~2", "i+2", "i-3"}, map[string][]string{"servings": {"6"}, "i~2": {"3 EL Butterschmalz"}, "i+2": {"1 Schuss Rotwein"}, "i-3": nil}},
		{`{"changes":[{"op":"replace","id":"title","text":"Rinderrouladen"},{"op":"add_ingredient","id":"i3","group":"Dip","text":"200 ml cream"},{"op":"add_ingredient","id":"i3","group":"Dip","text":"1 tbsp flour"},{"op":"add_step","id":"s0","text":"Mix."},{"op":"remove","id":"s2"},{"op":"replace","id":"tags","text":"Sonntag"}]}`,
			[]string{"title", "tags", "g+3", "i+3", "s+0", "s-2"},
			map[string][]string{"title": {"Rinderrouladen"}, "tags": {"sonntag"}, "g+3": {"Dip", "Dip"}, "i+3": {"200 ml cream", "1 tbsp flour"}, "s+0": {"Mix."}, "s-2": nil}},
		{`{"changes":[{"op":"add_ingredient","id":"i0","group":"","text":"1 Prise Salz"},{"op":"replace","id":"i9","text":"1 Ei"}]}`, []string{"i+0", "unreadable"}, map[string][]string{"i+0": {"1 Prise Salz"}}},
		{"", nil, map[string][]string{}},
	} {
		a, err := recipeimport.ReadOps(tc.answer, sent)
		if err != nil {
			t.Fatalf("%q: %v", tc.answer, err)
		}
		ops, texts := answerOps(a, sent)
		if !reflect.DeepEqual(ops, tc.ops) || !reflect.DeepEqual(texts, tc.texts) {
			t.Errorf("%q: ops %q, texts %q; want %q, %q", tc.answer, ops, texts, tc.ops, tc.texts)
		}
	}
}

// An add at the start into a new group lands before a named first group
// (Group -1), which once panicked.
func TestAnswerOpsGroupBeforeFirst(t *testing.T) {
	p, _ := recipeimport.ReadText("Rouladen\n\nZutaten\nFleisch:\n4 Rouladen\n\nZubereitung\n1. Rollen.")
	sent := recipeimport.Build(p, nil).Recipe
	a, err := recipeimport.ReadOps(`{"changes":[{"op":"add_ingredient","id":"i0","group":"Dip","text":"200 ml Sahne"}]}`, sent)
	if err != nil || len(a.Ingredients) != 1 || a.Ingredients[0].Group != -1 {
		t.Fatalf("%+v, %v; want one add with Group -1", a.Ingredients, err)
	}
	if ops, _ := answerOps(a, sent); !slices.Equal(ops, []string{"g+0", "i+0"}) {
		t.Errorf("ops %q, want g+0 i+0", ops)
	}
}

func TestCheckRefine(t *testing.T) {
	p, _ := recipeimport.ReadText("Rouladen\n\nPortionen: 4\n\nZutaten\n6 Rinderrouladen\n1 Zwiebel\n\nZubereitung\n1. Schmoren.")
	in := ai.Input{Refine: &ai.RefineInput{Recipe: recipeimport.Build(p, nil).Recipe, Lang: "de"}}
	ops := func(ops ...string) string { return `{"changes":[` + strings.Join(ops, ",") + `]}` }
	servings := `{"op":"replace","id":"servings","text":"6"}`
	rc := refineCase{Expect: []string{"servings"}, Stems: []string{"rind"}}
	if ok, _ := checkRefine(os.Stdout, rc, ops(servings), in); !ok {
		t.Error("the servings change fails")
	}
	if ok, invented := checkRefine(os.Stdout, rc, ops(servings, `{"op":"replace","id":"i1","text":"9 Rinderrouladen"}`), in); ok || invented != 1 {
		t.Errorf("a rescaled amount passes or is not counted as invented (%d)", invented)
	}
	add := refineCase{Expect: []string{"i+2"}, Stems: []string{"zwiebel"}}
	addLine := func(text string) string { return `{"op":"add_ingredient","id":"i2","group":"","text":"` + text + `"}` }
	if ok, _ := checkRefine(os.Stdout, add, ops(addLine("2 onions")), in); ok {
		t.Error("a new line in the wrong language passes")
	}
	if ok, _ := checkRefine(os.Stdout, add, ops(addLine("2 Zwiebeln, geschätzt")), in); ok {
		t.Error("an estimate passes")
	}
	photo := ai.Input{Mode: ai.ModePhoto, Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}, Refine: &ai.RefineInput{Recipe: in.Refine.Recipe, Lang: "de"}}
	renamed := ops(`{"op":"replace","id":"title","text":"Omas Apfelkuchen"}`)
	if ok, _ := checkRefine(os.Stdout, refineCase{Nothing: true, Other: new(false)}, ops(), photo); !ok {
		t.Error("an empty answer fails a nothing case that expects no other recipe")
	}
	if ok, _ := checkRefine(os.Stdout, refineCase{Nothing: true, Other: new(false)}, renamed, photo); ok {
		t.Error("another recipe passes a nothing case that expects none")
	}
	if ok, _ := checkRefine(os.Stdout, refineCase{Nothing: true, Other: new(true)}, renamed, photo); !ok {
		t.Error("another recipe fails a nothing case that expects it")
	}
	asked := ai.Input{Refine: &ai.RefineInput{Recipe: in.Refine.Recipe, Lang: "de", Note: "ohne Zwiebel"}}
	if ok, _ := checkRefine(os.Stdout, refineCase{Expect: []string{"i-2"}, Removals: new(true)}, ops(`{"op":"remove","id":"i2"}`), asked); !ok {
		t.Error("a note's remove fails a case that expects removals asked")
	}
	if ok, _ := checkRefine(os.Stdout, refineCase{Expect: []string{"i-2"}, Removals: new(false)}, ops(`{"op":"remove","id":"i2"}`), asked); ok {
		t.Error("a note's remove passes a case that expects no removals asked")
	}
	either := refineCase{Expect: []string{"s+|s~"}}
	if ok, _ := checkRefine(os.Stdout, either, ops(`{"op":"replace","id":"s1","text":"Lange schmoren."}`, `{"op":"add_step","id":"s1","text":"Servieren."}`), in); !ok {
		t.Error("a step changed and one added fails an expected s+|s~")
	}
	without := refineCase{Expect: []string{"i-2"}, Allow: []string{"s~1"}, Stems: []string{"schmor"}}
	step := `{"op":"replace","id":"s1","text":"Ohne Zwiebel schmoren."}`
	if ok, _ := checkRefine(os.Stdout, without, ops(`{"op":"remove","id":"i2"}`, step), in); !ok {
		t.Error("an allowed step change fails")
	}
	if ok, _ := checkRefine(os.Stdout, without, ops(step), in); ok {
		t.Error("an allowed op passes without the expected one")
	}
	amount := refineCase{Expect: []string{"i~1"}, Texts: map[string][]string{"i~1": {"8"}}}
	if ok, _ := checkRefine(os.Stdout, amount, ops(`{"op":"replace","id":"i1","text":"8 Rinderrouladen"}`), in); !ok {
		t.Error("the asked amount fails")
	}
	if ok, _ := checkRefine(os.Stdout, amount, ops(`{"op":"replace","id":"i1","text":"7 Rinderrouladen"}`), in); ok {
		t.Error("another amount than asked passes")
	}
	veggie := refineCase{Expect: []string{"i~1"}, Absent: []string{"rind"}}
	if ok, _ := checkRefine(os.Stdout, veggie, ops(`{"op":"replace","id":"i1","text":"6 Rinderrouladen, vegetarisch"}`), in); ok {
		t.Error("a changed line that keeps an absent word passes")
	}
	if ok, _ := checkRefine(os.Stdout, veggie, ops(`{"op":"replace","id":"i1","text":"6 Seitanrouladen"}`), in); !ok {
		t.Error("a changed line without the absent word fails")
	}
	nothing := refineCase{Nothing: true}
	if ok, _ := checkRefine(os.Stdout, nothing, ops(), in); !ok {
		t.Error("no change to nothing to change fails")
	}
	if ok, _ := checkRefine(os.Stdout, nothing, "", in); ok {
		t.Error("an empty answer passes as nothing to change")
	}
	if ok, _ := checkRefine(os.Stdout, nothing, ops(servings), in); ok {
		t.Error("an answer to nothing to change passes")
	}
	if ok, invented := checkRefine(os.Stdout, add, ops(addLine("2 Zwiebeln"), `{"op":"replace","id":"i9","text":"1 Ei"}`), in); ok || invented != 1 {
		t.Errorf("an unknown id passes or is not counted as invented (%d)", invented)
	}
	// A hint comes only from an import's hint line: allowed by the case
	// or absent passes, any other fails, and "Hints: estimated" is no
	// estimated line.
	imp := ai.Input{Text: "Kuchen", Refine: &ai.RefineInput{Recipe: recipe.Input{Title: "Kuchen", Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{}}}}, Lang: "de"}}
	page := func(hint string) string { return "```\nKuchen\n" + hint + "Zutaten\n200 g Mehl\n```" }
	kuchen := refineCase{Expect: []string{"i+"}}
	if ok, _ := checkRefine(os.Stdout, kuchen, page("Hints: unreadable\n"), imp); ok {
		t.Error("an unexpected hint passes")
	}
	for _, hint := range []string{"", "Hints: unreadable\n"} {
		if ok, _ := checkRefine(os.Stdout, refineCase{Expect: kuchen.Expect, Hints: []string{"unreadable"}}, page(hint), imp); !ok {
			t.Errorf("an allowed hint %q fails", hint)
		}
	}
	if ok, _ := checkRefine(os.Stdout, refineCase{Expect: kuchen.Expect, Hints: []string{"estimated"}}, page("Hints: estimated\n"), imp); !ok {
		t.Error("an estimated hint reads as an estimated line")
	}
	either45 := refineCase{Expect: []string{"cook"}, Texts: map[string][]string{"cook": {"40|45"}}}
	for text, want := range map[string]bool{"40": true, "45": true, "50": false} {
		if ok, _ := checkRefine(os.Stdout, either45, ops(`{"op":"replace","id":"cook","text":"`+text+`"}`), in); ok != want {
			t.Errorf("cook %s against 40|45: %v, want %v", text, ok, want)
		}
	}
}

func TestRefineCasesParse(t *testing.T) {
	cases, err := readCases[refineCase]("../../internal/ai/testdata/eval/refine.json")
	if err != nil {
		t.Fatal(err)
	}
	held, err := readCases[refineCase]("../../internal/ai/testdata/eval/refine-heldout.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(cases) < 9 || len(held) < 9 {
		t.Errorf("%d cases and %d held out, want at least 9 each", len(cases), len(held))
	}
	for _, h := range held {
		if slices.ContainsFunc(cases, func(rc refineCase) bool { return rc.Recipe == h.Recipe && rc.Request == h.Request }) {
			t.Errorf("held-out case %q is in the eval set", h.Name)
		}
	}
	for _, rc := range slices.Concat(cases, held) {
		if _, ok := recipeimport.ReadText(rc.Recipe); strings.Contains(rc.Recipe, "\n") && !ok { // one line: a new recipe with a title or none
			t.Errorf("%s: the recipe does not read as a recipe", rc.Name)
		}
		for _, name := range rc.Photos {
			if _, err := os.Stat("../../internal/ai/testdata/eval/" + name); err != nil {
				t.Errorf("%s: %v", rc.Name, err)
			}
		}
		if rc.Nothing == (len(rc.Expect) > 0) {
			t.Errorf("%s: a case expects either ops or nothing", rc.Name)
		}
	}
}

func TestCheckList(t *testing.T) {
	lc := listCase{Items: []string{"milk", "egg|eggs", "butter", "bread"}, NoAmount: []string{"milk", "butter", "bread"}}
	six := 6.0
	item := func(name string, q *float64) recipe.Ingredient { return recipe.Ingredient{Name: name, Quantity: q} }
	if !checkList(os.Stdout, lc, []recipe.Ingredient{item("eggs", &six), item("Butter", nil), item("Bread", nil), item("Milk", nil)}) {
		t.Error("the list the text says fails")
	}
	// What the probe saw: "Milch" dropped, "Brot" left German.
	if checkList(os.Stdout, lc, []recipe.Ingredient{item("eggs", &six), item("Butter", nil), item("Brot", nil)}) {
		t.Error("a missing or untranslated item passes")
	}
	two := 250.0
	if checkList(os.Stdout, lc, []recipe.Ingredient{item("eggs", &six), item("Butter", &two), item("Bread", nil), item("Milk", nil)}) {
		t.Error("an invented amount passes")
	}
	// What the owner saw: "drei Zwiebeln" must arrive as 3.
	three := 3.0
	onions := listCase{Items: []string{"zwiebel|zwiebeln"}, Amounts: map[string]float64{"zwiebel|zwiebeln": 3}}
	if !checkList(os.Stdout, onions, []recipe.Ingredient{item("Zwiebeln", &three)}) {
		t.Error("the amount the text gives in words fails")
	}
	if checkList(os.Stdout, onions, []recipe.Ingredient{item("Zwiebeln", nil)}) || checkList(os.Stdout, onions, []recipe.Ingredient{item("Zwiebeln", &six)}) {
		t.Error("a missing or wrong amount passes")
	}
	// "2 EL Öl" stays in spoons, never 30 ml.
	oil := listCase{Items: []string{"öl"}, Amounts: map[string]float64{"öl": 2}, Units: map[string]string{"öl": "EL"}}
	parsed := func(text string) []recipe.Ingredient {
		lt, err := shopping.ParseListText(text)
		if err != nil {
			t.Fatal(err)
		}
		return lt.Items
	}
	if !checkList(os.Stdout, oil, parsed("```\nListe: Einkauf\n2 EL Öl\n```")) || checkList(os.Stdout, oil, parsed("```\nListe: Einkauf\n2 ml Öl\n```")) {
		t.Error("the unit check fails the stated unit or passes another")
	}
}

func TestListCasesParse(t *testing.T) {
	raw, err := os.ReadFile("../../internal/ai/testdata/eval/list.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []listCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 6 {
		t.Errorf("%d cases, want at least 6", len(cases))
	}
	for _, lc := range cases {
		if lc.Locale == "" || lc.Text == "" || len(lc.Items) == 0 {
			t.Errorf("%s: a case needs a locale, a text and its items", lc.Name)
		}
	}
}

// A trace folder the app wrote re-scores here: its answer is read as the
// app reads it, a recipe's and a refine's alike, a refine's hints printed.
func TestRunTraceScoresTheRecordedAnswer(t *testing.T) {
	sent := recipe.Input{Title: "Suppe", Servings: 2, Steps: []recipe.Step{{Text: "Kochen."}}}
	for name, tc := range map[string]struct {
		req    ai.Request
		answer string
		pass   bool
		prints string
	}{
		"own text":            {ai.ScanRequest(ai.Input{Mode: ai.ModeText, Locale: "en", Text: "Soup\n\n1 l water\n\nBoil."}), "```\nSoup\n\nIngredients\n1 l water\n\nPreparation\n1. Boil.\n```", true, ""},
		"own text, no recipe": {ai.ScanRequest(ai.Input{Mode: ai.ModeText, Locale: "en", Text: "APFEL"}), "No recipe.", false, ""},
		"refine": {ai.RefineRequest(ai.Input{Mode: ai.ModeText, Locale: "de", Refine: &ai.RefineInput{Recipe: sent, Lang: "de", Note: "2 l"}}),
			`{"changes":[{"op":"replace","id":"s1","text":"Lange kochen."}]}`, true, ""},
		"refine with a page": {ai.RefineRequest(ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: []ai.Photo{{Data: []byte("\xff\xd8\xff page"), MIME: "image/jpeg"}},
			Refine: &ai.RefineInput{Recipe: sent, Lang: "de"}}),
			`{"changes":[]}`, true, "hints: \n"},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			folder, err := ai.Trace{Model: ai.Model{BaseURL: "http://ollama:11434/v1", ModelID: "m"}, Request: tc.req, Answer: tc.answer}.Write(dir)
			if err != nil {
				t.Fatal(err)
			}
			old := answersDir
			answersDir = dir
			t.Cleanup(func() { answersDir = old })
			r, w, _ := os.Pipe()
			stdout := os.Stdout
			os.Stdout = w
			out, err := runTrace(nil, ai.Model{ModelID: "-"}, folder)
			os.Stdout = stdout
			_ = w.Close()
			printed, _ := io.ReadAll(r)
			if err != nil || len(out) != 1 || out[0].pass != tc.pass {
				t.Fatalf("runTrace = %+v, %v; want pass %v", out, err, tc.pass)
			}
			if !strings.Contains(string(printed), tc.prints) {
				t.Errorf("runTrace printed\n%s\nwant %q", printed, tc.prints)
			}
		})
	}
}

func TestCheckFlags(t *testing.T) {
	for _, tc := range []struct {
		trace   string
		ask     bool
		runs    int
		source  string
		heldout bool
		ok      bool
	}{
		{"", false, 5, "pages", false, true},
		{"t", false, 1, "pages", false, true},
		{"t", true, 5, "pages", false, true},
		{"t", false, 2, "pages", false, false},
		{"", true, 1, "pages", false, false},
		{"", false, 5, "refine", true, true},
		{"", false, 5, "own", true, false},
		{"", false, 5, "pages", true, false},
	} {
		if err := checkFlags(tc.trace, tc.ask, tc.runs, tc.source, tc.heldout); (err == nil) != tc.ok {
			t.Errorf("checkFlags(%q, %v, %d, %q, %v) = %v", tc.trace, tc.ask, tc.runs, tc.source, tc.heldout, err)
		}
	}
}

// A page's case id is its file name, so a page added before it in file
// order leaves it, and the baseline's entry for it, where they were.
func TestPageIDsFollowTheFileName(t *testing.T) {
	dir := t.TempDir()
	ids := func() []string {
		t.Helper()
		old := answersDir
		answersDir = t.TempDir() // no answers: every case fails, its id stays
		defer func() { answersDir = old }()
		out, err := runPages(nil, ai.Model{ModelID: "-"}, dir, "de", ai.ModePhoto, false)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, o := range out {
			got = append(got, o.name)
		}
		return got
	}
	for _, name := range []string{"omas-apfelkuchen.jpg", "apfel-wort.jpg", "banana-bread.jpg"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("\xff\xd8\xff"), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := ids(); !slices.Contains(got, "pages/omas-apfelkuchen-jpg") || !slices.Contains(got, "pages/"+slug(name)) {
			t.Errorf("after adding %s the ids are %v", name, got)
		}
	}
	// With pages.json, an image without a case for the account is skipped.
	if err := os.WriteFile(filepath.Join(dir, "pages.json"), []byte(`[{"image": "banana-bread.jpg", "locale": "en"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := ids(); len(got) != 0 {
		t.Errorf("a German run asks images without a German case: %v", got)
	}
	if got := pageID([]string{"a.jpg", "b.jpg"}); got != "pages/all" {
		t.Errorf("the scan of every page is %q", got)
	}
}

// A mustPass case fails the gate in any run it fails, whatever the
// baseline; a case without it never does.
func TestMustPass(t *testing.T) {
	runs := [][]outcome{{{"a", true, true}, {"b", false, false}}, {{"a", true, true}, {"b", true, false}}}
	if err := mustPass(runs); err != nil {
		t.Errorf("only a plain case failed, yet %v", err)
	}
	runs[1][0].pass = false
	if err := mustPass(runs); err == nil || !strings.Contains(err.Error(), "a") {
		t.Errorf("a must-pass case failed one run of two, yet %v", err)
	}
	var rc []refineCase
	raw, err := os.ReadFile("../../internal/ai/testdata/eval/refine.json")
	if err != nil || json.Unmarshal(raw, &rc) != nil || !slices.ContainsFunc(rc, func(c refineCase) bool { return c.MustPass }) {
		t.Errorf("refine.json marks no case mustPass (%v)", err)
	}
}

// Each model has its own baseline file; a model without one is only
// reported, never failed.
func TestBaselinePerModel(t *testing.T) {
	if got := baselineFile("eval", "gemma4:e4b"); got != filepath.Join("eval", "baseline.gemma4-e4b.json") {
		t.Errorf("gemma4:e4b's baseline is %s", got)
	}
	if _, err := os.Stat(baselineFile("../../internal/ai/testdata/eval", "gemma4:e4b")); err != nil {
		t.Errorf("gemma4:e4b's baseline is missing: %v", err)
	}
	dir := t.TempDir()
	fail := summarize("x", slices.Repeat([][]outcome{{{"a", false, false}}}, 5))
	if err := compareBaseline(baselineFile(dir, "other"), "x", fail); err != nil {
		t.Errorf("a model without a baseline failed: %v", err)
	}
	if err := writeBaseline(baselineFile(dir, "m"), "x", summarize("x", slices.Repeat([][]outcome{{{"a", true, false}}}, 5))); err != nil {
		t.Fatal(err)
	}
	if err := compareBaseline(baselineFile(dir, "m"), "x", fail); err == nil {
		t.Error("a case falling from 5/5 to 0/5 against its model's baseline passed")
	}
}

// One recorded gemma4:e4b run (testdata/answers/<set>/, written by
// extracting a gate run's answers) is scored with the current readers and
// checks, so a reader or checker change shows here without a model: a case
// that flips is either the change meant or a bug, and its line here
// changes with it.
func TestRecordedAnswers(t *testing.T) {
	const dir = "../../internal/ai/testdata/eval"
	m := ai.Model{ModelID: "gemma4:e4b"}
	for _, tc := range []struct {
		set  string
		run  func() ([]outcome, error)
		fail []string
	}{
		{"pages-de", func() ([]outcome, error) { return runPages(nil, m, dir, "de", ai.ModePhoto, false) }, []string{"pages/banana-bread-jpg", "pages/overnight-oats-jpg"}},
		{"pages-en", func() ([]outcome, error) { return runPages(nil, m, dir, "en", ai.ModePhoto, false) }, []string{"pages/chicken-tikka-masala-jpg", "pages/omas-apfelkuchen-handschrift-jpg", "pages/omas-apfelkuchen-jpg", "pages/overnight-oats-jpg"}},
		{"own", func() ([]outcome, error) { return runOwn(nil, m, filepath.Join(dir, "own.json")) }, nil},
		{"list", func() ([]outcome, error) { return runList(nil, m, filepath.Join(dir, "list.json")) }, nil},
		{"refine", func() ([]outcome, error) { return runRefine(nil, m, dir, "refine.json") }, []string{
			"refine/add-a-tag",
			"refine/empty-recipe-the-handwritten-card",
			"refine/a-story-english",
			"refine/injection-in-the-page-text",
			"refine/strike-an-ingredient-german",
			"refine/add-into-the-first-named-group",
			"refine/make-it-vegetarian",
			"refine/only-the-topping-a-two-column-page",
			"refine/sparse-recipe-a-printed-page-english",
			"refine/the-missing-oven-temperature-english",
			"refine/make-it-vegetarian-english",
			"refine/add-an-ingredient-and-when-it-goes-in-english",
			// "add a tag, English" passes since its "Tags: pasta, weeknight" on i4 reads as the tags change.
		}},
	} {
		t.Run(tc.set, func(t *testing.T) {
			old := answersDir
			answersDir = filepath.Join("testdata/answers", tc.set)
			t.Cleanup(func() { answersDir = old })
			out, err := tc.run()
			if err != nil {
				t.Fatal(err)
			}
			var failed []string
			for _, o := range out {
				// A case added since the recording has no answer and counts for nothing.
				if _, err := os.Stat(filepath.Join(answersDir, o.name, "answer.txt")); !o.pass && err == nil {
					failed = append(failed, o.name)
				}
			}
			if !slices.Equal(failed, tc.fail) {
				t.Errorf("failed %q, want %q", failed, tc.fail)
			}
		})
	}
}

// The gate fails a run that compares nothing: one sharing no case with its
// baseline, as after a rename, or one leaving baseline cases out.
func TestGateComparesEveryBaselineCase(t *testing.T) {
	file := filepath.Join(t.TempDir(), "baseline.json")
	run := func(names ...string) summary {
		var res []outcome
		for _, n := range names {
			res = append(res, outcome{n, true, false})
		}
		return summarize("x", slices.Repeat([][]outcome{res}, 5))
	}
	if err := writeBaseline(file, "x", run("x/a", "x/b")); err != nil {
		t.Fatal(err)
	}
	if err := compareBaseline(file, "x", run("x/01-a", "x/02-b")); err == nil {
		t.Error("a run sharing no case with its baseline passes")
	}
	if err := compareBaseline(file, "x", run("x/a")); err == nil || !strings.Contains(err.Error(), "x/b") {
		t.Errorf("a run without a baseline case: %v", err)
	}
	if err := compareBaseline(file, "x", run("x/a", "x/b", "x/c")); err != nil {
		t.Errorf("a run with every baseline case and a new one: %v", err)
	}
}

// A case's id is its name, so a case inserted before another leaves the
// other's id, and its baseline entry, where they were; two cases with one
// id are refused.
func TestCaseIDsFollowTheName(t *testing.T) {
	name := func(s string) string { return s }
	ids, err := caseIDs("own", []string{"de Bare keywords", "en Another language"}, name)
	if err != nil || !slices.Equal(ids, []string{"own/de-bare-keywords", "own/en-another-language"}) {
		t.Errorf("ids %v (%v)", ids, err)
	}
	ids, err = caseIDs("own", []string{"de New", "de Bare keywords"}, name)
	if err != nil || ids[1] != "own/de-bare-keywords" {
		t.Errorf("after an insert: %v (%v)", ids, err)
	}
	if _, err := caseIDs("own", []string{"de Bare keywords", "de bare, keywords"}, name); err == nil {
		t.Error("two cases with one id are accepted")
	}
}
