package recipeimport_test

import (
	"reflect"
	"testing"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// reviewed builds a one-line draft from sent and says whether its line
// is marked invented.
func reviewed(sent, line string) bool {
	d := recipeimport.Build(recipeimport.Page{Title: "T", Sent: sent, Groups: []recipeimport.PageGroup{{Lines: []string{line}}}}, nil)
	return len(d.Review) > 0 && d.Review[0].Invented
}

func TestInventedNumbersByValue(t *testing.T) {
	for name, c := range map[string]struct {
		sent, line string
		marked     bool
	}{
		"same number":             {"3 Eier", "3 Eier", false},
		"invented amount":         {"Mehl, Zucker", "250 g Mehl", true},
		"no number at all":        {"Mehl", "Mehl", false},
		"decimal comma as point":  {"0,5 l Milch", "0.5 l Milch", false},
		"decimal point as comma":  {"0.5 l milk", "0,5 l Milch", false},
		"slash fraction as ½":     {"1/2 TL Salz", "½ TL Salz", false},
		"½ as decimal":            {"½ cup sugar", "0.5 cup sugar", false},
		"mixed spaced as glued":   {"1 ½ cups flour", "1½ cups flour", false},
		"mixed as decimal":        {"1 1/2 cups flour", "1.5 cups flour", false},
		"decimal as mixed":        {"1,5 Tassen Mehl", "1 ½ Tassen Mehl", false},
		"third rounded":           {"⅓ cup oil", "0.33 cup oil", false},
		"range covers lower":      {"2-3 Zwiebeln", "2 Zwiebeln", false},
		"range covers upper":      {"2–3 Zwiebeln", "3 Zwiebeln", false},
		"range covers range":      {"2-3 Zwiebeln", "2–3 Zwiebeln", false},
		"range word":              {"2 bis 3 Zwiebeln", "3 Zwiebeln", false},
		"outside the range":       {"2-3 Zwiebeln", "4 Zwiebeln", true},
		"glued unit":              {"200g Butter", "200 g Butter", false},
		"glued spoon":             {"2EL Öl", "2 EL Öl", false},
		"glued temperature":       {"bei 180°C backen", "180 g Mehl", false},
		"thousands":               {"1.000 g Mehl", "1000 g Mehl", false},
		"written German":          {"drei Eier", "3 Eier", false},
		"written English":         {"two onions", "2 onions", false},
		"a dozen":                 {"a dozen eggs", "12 eggs", false},
		"ein Dutzend":             {"ein Dutzend Eier", "12 Eier", false},
		"half":                    {"half a lemon", "0.5 lemon", false},
		"halbe":                   {"eine halbe Zitrone", "½ Zitrone", false},
		"article counts as one":   {"eine Zwiebel", "1 Zwiebel", false},
		"anywhere in the text":    {"Zutaten für 4\nMehl\n\nmit 4 Eiern verrühren", "4 Eier", false},
		"converted cup":           {"1 cup milk", "240 ml milk", true},
		"converted, half kept":    {"1 cup milk", "1 cup (240 ml) milk", true},
		"word not read in answer": {"Mehl", "drei Eier", false},
		"two spaces before ½":     {"1  ½ l Milch", "1.5 l Milch", false},
		"two spaces before 1/2":   {"Milch 2  1/2 Liter", "2.5 l Milch", false},
		// A list or step number is an order, never an amount.
		"list number":   {"Kuchen\n1. Mehl\n2. Zucker\n3. Butter\n4. Eier", "2 Eier", true},
		"list number 3": {"Kuchen\n1. Mehl\n2. Zucker\n3. Butter\n4. Eier", "3 EL Zucker", true},
		"step word":     {"Schritt 2: Eier verquirlen", "2 Eier", true},
		// An article is one only before a word that is no unit.
		"article before unit":   {"eine Prise Salz", "1 Prise Salz", true},
		"article before can":    {"a can of tomatoes, salt", "1 tsp salt", true},
		"English article in de": {"2 EL Öl, Zwiebel an die Seite schieben", "1 Zwiebel", true},
		"one is always one":     {"one onion", "1 onion", false},
		"slash both sides":      {"bei 180/160 Grad backen", "160 °C", false},
		"slash in the answer":   {"180 oder 160 Grad", "180/160 °C", false},
		"slash half invented":   {"180 Grad", "180/160 °C", true},
		"teens":                 {"dreizehn Eier", "13 Eier", false},
		"tens":                  {"twenty almonds", "20 almonds", false},
		"hundreds":              {"zweihundert Gramm Mehl", "200 g Mehl", false},
		"zweieinhalb":           {"zweieinhalb Tassen Mehl", "2.5 Tassen Mehl", false},
		"a third":               {"ein Drittel Tasse Öl", "⅓ Tasse Öl", false},
		"an eighth":             {"ein Achtel Sahne", "0.125 l Sahne", false},
		"three quarters":        {"three quarters cup sugar", "0.75 cup sugar", false},
		"couple":                {"a couple of eggs", "2 eggs", false},
		"paar":                  {"ein paar Eier", "2 Eier", false},
		"and a half":            {"one and a half cups flour", "1.5 cups flour", false},
		"und eine halbe":        {"1 und eine halbe Tasse Mehl", "1.5 Tassen Mehl", false},
		"mixed whole part":      {"4 1/2 Tassen Mehl", "4 Tassen Mehl", false},
		"mixed fraction part":   {"4 ½ cups flour", "½ cup flour", false},
	} {
		if got := reviewed(c.sent, c.line); got != c.marked {
			t.Errorf("%s: %q from %q marked = %v, want %v", name, c.line, c.sent, got, c.marked)
		}
	}
}

func TestInventedNumbersNeedSentText(t *testing.T) {
	if reviewed("", "250 g Mehl") {
		t.Error("an answer without sent text (a photo) was checked")
	}
}

func TestInventedNumbersOutsideIngredients(t *testing.T) {
	ninety, sixty, seventy, seventyFive, twenty, thirty := 90, 60, 70, 75, 20, 30
	for name, c := range map[string]struct {
		p    recipeimport.Page
		hint bool
	}{
		"step temperature":        {recipeimport.Page{Sent: "Kuchen backen bis goldbraun", Steps: []string{"Bei 180 °C backen."}}, true},
		"step as sent":            {recipeimport.Page{Sent: "bei 180 Grad 45 min backen", Steps: []string{"Bei 180 °C 45 Min. backen."}}, false},
		"servings invented":       {recipeimport.Page{Sent: "Mehl", Servings: 4}, true},
		"servings as sent":        {recipeimport.Page{Sent: "für vier Personen", Servings: 4}, false},
		"cook time invented":      {recipeimport.Page{Sent: "kochen", CookMinutes: &ninety}, true},
		"cook time as sent":       {recipeimport.Page{Sent: "90 min kochen", CookMinutes: &ninety}, false},
		"one hour":                {recipeimport.Page{Sent: "1 Stunde ruhen", PrepMinutes: &sixty}, false},
		"hour and a half":         {recipeimport.Page{Sent: "simmer 1 ½ hours", CookMinutes: &ninety}, false},
		"hours and minutes":       {recipeimport.Page{Sent: "1 Stunde 30 Minuten schmoren", CookMinutes: &ninety}, false},
		"clock hours":             {recipeimport.Page{Sent: "1:30 h garen", CookMinutes: &ninety}, false},
		"h and min":               {recipeimport.Page{Sent: "1 h 15 min backen", CookMinutes: &seventyFive}, false},
		"written minutes":         {recipeimport.Page{Sent: "zwanzig Minuten backen", CookMinutes: &twenty}, false},
		"not whole hours":         {recipeimport.Page{Sent: "1 Std. ruhen", PrepMinutes: &seventy}, true},
		"any number no hour":      {recipeimport.Page{Sent: "2 Eier, ½ TL Salz, braten", CookMinutes: &thirty}, true},
		"article no hour":         {recipeimport.Page{Sent: "eine Zwiebel kochen", CookMinutes: &sixty}, true},
		"list number no servings": {recipeimport.Page{Sent: "Kuchen\n1. Mehl\n2. Zucker\n3. Butter\n4. Eier", Servings: 4}, true},
		"description":             {recipeimport.Page{Sent: "Mehl", Description: "Reicht für 6 Personen."}, true},
		"group name":              {recipeimport.Page{Sent: "Mehl", Groups: []recipeimport.PageGroup{{Name: "Teig für 2 Bleche", Lines: []string{"Mehl"}}}}, true},
		"photo, no check":         {recipeimport.Page{Steps: []string{"Bei 180 °C backen."}, Servings: 4}, false},
	} {
		c.p.Title = "T"
		d := recipeimport.Build(c.p, nil)
		if got := reflect.DeepEqual(d.Hints, []string{"estimated"}); got != c.hint {
			t.Errorf("%s: hints = %v, want estimated %v", name, d.Hints, c.hint)
		}
	}
}

// readAnswer reads an AI answer the way FromAnswer does, without a database.
func readAnswer(t *testing.T, answer, sent string) recipeimport.Draft {
	t.Helper()
	p, ok := recipeimport.ReadText(answer)
	if !ok {
		t.Fatal("answer not read")
	}
	p.Sent = sent
	return recipeimport.Build(p, nil)
}

func TestInventedNumbersGermanAnswer(t *testing.T) {
	sent := "Rührkuchen: Mehl, Zucker, Butter, drei Eier, ½ Päckchen Backpulver. Alles verrühren, backen bis goldbraun."
	d := readAnswer(t, "```\nRührkuchen\n\nPortionen: 12\nKochzeit: 45 Min.\n\nZutaten\n250 g Mehl\nZucker\nButter\n3 Eier\n0,5 Päckchen Backpulver\n\nZubereitung\n1. Alles verrühren.\n2. Bei 180 °C backen, bis er goldbraun ist.\n```", sent)
	var lines []string
	for _, r := range d.Review {
		if r.Invented {
			lines = append(lines, r.Line)
		}
	}
	if !reflect.DeepEqual(lines, []string{"250 g Mehl"}) {
		t.Errorf("reviewed %q, want only the invented flour", lines)
	}
	if !reflect.DeepEqual(d.Hints, []string{"estimated"}) {
		t.Errorf("hints = %v, want estimated for the invented servings, time and heat", d.Hints)
	}
}

func TestInventedNumbersEnglishAnswer(t *testing.T) {
	sent := "pancakes for 4: 1 1/2 cups flour, two eggs, a pinch of salt, 300ml milk. whisk, rest 10 min, fry."
	d := readAnswer(t, "```\nPancakes\n\nServings: 4\n\nIngredients\n1.5 cups flour\n2 eggs\n1 pinch salt\n300 ml milk\n\nPreparation\n1. Whisk everything.\n2. Rest for 10 min.\n3. Fry.\n```", sent)
	if len(d.Review) != 0 || len(d.Hints) != 0 {
		t.Errorf("a faithful answer was marked: review %v, hints %v", d.Review, d.Hints)
	}
}

// FuzzInventedNumbers holds any sent text against any answer line; it
// must never panic. `go test -fuzz` writes a failing input to
// testdata/fuzz; commit one only as a regression seed.
func FuzzInventedNumbers(f *testing.F) {
	f.Add("1  ½ l Milch", "1.5 l Milch")
	f.Add("Milch 2  1/2 Liter", "2 1/2 l Milch")
	f.Add("bei 180/160 Grad, 1:30 h", "zweieinhalb Tassen ⅓")
	f.Add("1/0 l x\n1 ½ Tassen", "1.000,5 g")
	f.Fuzz(func(t *testing.T, sent, line string) {
		reviewed(sent, line)
	})
}
