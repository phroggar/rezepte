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
	listWord:           "List",
	detailKeys: map[string][]string{
		"servings": {"Servings"}, "prep": {"Prep time"}, "cook": {"Cook time"}, "tags": {"Tags"}, "source": {"Source"},
	},
	minuteWords: []string{"min", "mins", "minute", "minutes"},
	hourWords:   []string{"h", "hr", "hrs", "hour", "hours"},
	promo: []*regexp.Regexp{
		regexp.MustCompile(`(?i)\b\d[\d,.]*\s+ratings?\b`),
		regexp.MustCompile(`★`),
	},
}
