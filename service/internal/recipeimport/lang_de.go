package recipeimport

import "regexp"

// german reads German recipes, Chefkoch's included.
var german = &language{
	tag: "de",
	units: []string{
		"g", "gr", "Gramm", "kg", "mg", "ml", "cl", "dl", "l", "Liter",
		"TL", "TL.", "EL", "EL.", "Teelöffel", "Esslöffel", "Msp", "Msp.", "Prise", "Prisen",
		"Pck", "Pck.", "Päckchen", "Pkg", "Pkg.", "Packung", "Packungen", "Dose", "Dosen",
		"Flasche", "Flaschen", "Bund", "Bunde", "Bünde", "Stück", "Stücke", "Stk", "Stk.", "Zehe", "Zehen", "Scheibe", "Scheiben",
		"Becher", "Tasse", "Tassen", "Glas", "Gläser", "Handvoll",
		"Zweig", "Zweige", "Blatt", "Blätter", "Würfel",
		"Stange", "Stangen", //nolint:misspell // German unit, not "Strange"
	},
	thousandsSeparators: []string{"."},
	decimalSeparators:   []string{","},
	rangeWords:          []string{"bis"},
	pluralMarkers:       []string{"(n)", "(s)", "(e)", "(en)", "(er)", "/n", "/e", "/en", "/s", "/er"},
	// "groß", "klein" and "gut" are left out alone: after a unit they
	// usually start the name ("1 Bund klein geschnittene Petersilie", "1 EL
	// gut gekühlte Butter"); "gut gehäuft" is a phrase of its own.
	unitModifiers: []string{
		"gehäuft", "gut gehäuft", "leicht gehäuft",
		"gestrichen", "leicht gestrichen", "knapp",
	},
	vague:              []string{"n.B.", "nach Belieben", "nach Geschmack", "etwas", "optional"},
	ingredientHeadings: []string{"Zutaten", "Zutaten für …"},
	stepHeadings:       []string{"Zubereitung", "Anleitung", "Schritte"},
	stepWords:          []string{"Schritt"},
	recipeUnits:        []string{"g", "kg", "ml", "l", "EL", "TL", "Prise", "Stück", "Bund", "Zehe", "Dose", "Packung"},
	listUnits:          []string{"g", "kg", "ml", "l", "Stück", "Bund", "Dose", "Glas", "Becher", "Flasche", "Packung"},
	countUnits:         []string{"Stück", "Stücke", "Stk"},
	listWord:           "Liste",
	detailKeys: map[string][]string{
		"servings": {"Portionen"}, "prep": {"Vorbereitung"}, "cook": {"Kochzeit"}, "tags": {"Tags"}, "source": {"Quelle"},
	},
	hintKeys:    []string{"Hinweise"},
	hintWords:   map[string][]string{"unreadable": {"unlesbar", "unleserlich"}, "estimated": {"geschätzt"}},
	minuteWords: []string{"Min.", "Min", "Minuten", "Minute"},
	hourWords:   []string{"Std.", "Std", "Stunden", "Stunde", "h"},
	numberWords: map[string]float64{
		"eins": 1, "zwei": 2, "zwo": 2, "drei": 3, "vier": 4, "fünf": 5, "sechs": 6, "sieben": 7,
		"acht": 8, "neun": 9, "zehn": 10, "elf": 11, "zwölf": 12, "dreizehn": 13, "vierzehn": 14,
		"fünfzehn": 15, "sechzehn": 16, "siebzehn": 17, "achtzehn": 18, "neunzehn": 19,
		"zwanzig": 20, "dreißig": 30, "vierzig": 40, "fünfzig": 50, "sechzig": 60, "siebzig": 70,
		"achtzig": 80, "neunzig": 90, "hundert": 100, "einhundert": 100, "zweihundert": 200,
		"dutzend": 12, "paar": 2,
		"halb": 0.5, "halbe": 0.5, "halben": 0.5, "halber": 0.5, "halbes": 0.5, "hälfte": 0.5,
		"drittel": 1.0 / 3, "viertel": 0.25, "achtel": 0.125, "dreiviertel": 0.75,
		"anderthalb": 1.5, "eineinhalb": 1.5, "zweieinhalb": 2.5, "dreieinhalb": 3.5,
	},
	oneWords:  []string{"ein", "eine", "einen", "einem", "einer", "eines"},
	halfWords: []string{"einhalb", "und ein halb", "und eine halbe"},
	promo: []*regexp.Regexp{
		regexp.MustCompile(`(?i)^Über \d[\d.]* Bewertungen`),
		regexp.MustCompile(`►`),
	},
}
