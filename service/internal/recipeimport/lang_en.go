package recipeimport

import "regexp"

// english reads English recipes, American and British.
var english = &language{
	tag: "en",
	units: []string{
		"g", "gram", "grams", "kg", "kilogram", "kilograms", "mg", "ml", "milliliter", "milliliters",
		"l", "liter", "liters",
		"millilitre", "millilitres", "litre", "litres", // spelling:allow: what British cooks write
		"tsp", "tsp.", "tbsp", "tbsp.", "teaspoon", "teaspoons", "tablespoon", "tablespoons",
		"cup", "cups", "pint", "pints", "quart", "quarts",
		"oz", "oz.", "ounce", "ounces", "lb", "lb.", "lbs", "lbs.", "pound", "pounds",
		"pinch", "pinches", "dash", "dashes", "handful", "handfuls", "clove", "cloves", "stalk", "stalks",
		"can", "cans", "slice", "slices", "bunch", "bunches", "sprig", "sprigs", "stick", "sticks",
		"piece", "pieces", "pc", "pcs", "pack", "packs", "bottle", "bottles", "jar", "jars", "fl oz",
	},
	rangeWords:         []string{"to"},
	pluralMarkers:      []string{"(s)", "(es)"},
	unitModifiers:      []string{"heaped", "heaping", "level", "rounded", "scant", "generous"},
	vague:              []string{"to taste", "some", "optional"},
	ingredientHeadings: []string{"Ingredients", "You'll need", "Youll need"},
	stepHeadings:       []string{"Method", "Instructions", "Directions", "Preparation"},
	stepWords:          []string{"Step"},
	recipeUnits:        []string{"g", "kg", "ml", "l", "tbsp", "tsp", "pinch", "piece", "bunch", "clove", "can", "pack"},
	listUnits:          []string{"g", "kg", "ml", "l", "piece", "bunch", "can", "jar", "cup", "bottle", "pack"},
	countUnits:         []string{"piece", "pieces", "pc", "pcs"},
	listWord:           "List",
	detailKeys: map[string][]string{
		"servings": {"Servings"}, "prep": {"Prep time"}, "cook": {"Cook time"}, "tags": {"Tags"}, "source": {"Source"},
	},
	hintKeys:    []string{"Hints"},
	hintWords:   map[string][]string{"unreadable": {"unreadable"}, "estimated": {"estimated"}},
	minuteWords: []string{"min", "mins", "minute", "minutes"},
	hourWords:   []string{"h", "hr", "hrs", "hour", "hours"},
	numberWords: map[string]float64{
		"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
		"nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14,
		"fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
		"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70,
		"eighty": 80, "ninety": 90, "hundred": 100, "dozen": 12, "couple": 2,
		"half": 0.5, "halves": 0.5, "third": 1.0 / 3, "thirds": 1.0 / 3, "quarter": 0.25, "quarters": 0.25,
	},
	oneWords:  []string{"a", "an"},
	halfWords: []string{"and a half"},
	promo: []*regexp.Regexp{
		regexp.MustCompile(`(?i)\b\d[\d,.]*\s+ratings?\b`),
		regexp.MustCompile(`★`),
	},
}
