package recipeimport

// Test hooks: the language tables and the parsing steps that take one, for
// the tests in recipeimport_test. A new language needs no hook of its own:
// LanguageByTag finds every registered table.
var (
	AnyLanguage          = anyLanguage
	Languages            = languages
	LanguageByTag        = byTag
	ParseLineWith        = parseLine
	ReadTextWith         = readText
	DetectLanguage       = detectLanguage
	StripAuthorFromTitle = stripAuthorFromTitle
	RemovePromo          = removePromo
	SplitTrailingNote    = splitTrailingNote
	SameName             = sameName
	RelatedName          = relatedName
)

// Tag returns a table's language tag.
func (l *language) Tag() string { return l.tag }

// ReadDuration reads a time value; see readDuration.
var ReadDuration = readDuration

// StructureWords returns the table's headings, detail keys and hint keys by field.
func (l *language) StructureWords() map[string][]string {
	words := map[string][]string{
		"ingredientHeadings": l.ingredientHeadings, "stepHeadings": l.stepHeadings, "hintKeys": l.hintKeys,
	}
	for f, keys := range l.detailKeys {
		words[f+"Keys"] = keys
	}
	return words
}

// ClampInput and ClampIngredient are the clamps, for the boundary test.
var (
	ClampInput      = clampInput
	ClampIngredient = clampIngredient
)

// ReadAmount reads a whole field as an amount the way an ingredient line's
// quantity is read, or false: the match must cover s and be no range.
func ReadAmount(s string, lang *language) (float64, bool) {
	m := lang.patterns().quantity.FindStringSubmatchIndex(s)
	if m == nil || m[1] != len(s) || m[4] >= 0 {
		return 0, false
	}
	return readQuantity(s, lang)
}
