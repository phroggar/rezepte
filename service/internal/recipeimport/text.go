package recipeimport

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// ReadText reads a recipe someone copied as plain text: first line title
// (unless it is a heading or opens a block of detail lines),
// detail lines ("Portionen: 4") and description, headed or guessed
// ingredient block in groups, steps by number, bullet or paragraph. Pasted
// text declares no language, so the table that recognizes most of its
// ingredient lines reads them (detectLanguage); Page.Language names it.
func ReadText(text string) (Page, bool) {
	p := ReadPartial(text)
	if !p.isRecipe() {
		return Page{}, false
	}
	return p, true
}

// ReadPartial is ReadText's reading without its verdict: what text reads
// as so far, even before its first ingredient or step, for an answer still
// being written. ReadText is this reading plus the verdict, so the two
// never read a text differently.
func ReadPartial(text string) Page {
	p, _ := readShaped(text)
	return p
}

// ReadShape is ReadText's verdict beside the text's own shape, from the
// same reading. recipe is the import's acceptance, generous on purpose:
// any line opening with an amount is an ingredient, so "180 Grad, eine
// Stunde" passes. structured says the text is laid out as a recipe
// already: an ingredients heading, and a method heading or numbered steps.
func ReadShape(text string) (recipe, structured bool) {
	p, structured := readShaped(text)
	return p.isRecipe(), structured
}

// Headed reports a line that opens an ingredient list, in any language. An
// AI answer that lacks the heading its format asks for is no recipe, however
// many numbered lines it holds.
// Headed("Kuchen\nZutaten\n200 g Mehl") = true.
func Headed(text string) bool {
	re := anyLanguage.patterns().ingredientHeading
	return slices.ContainsFunc(PrepLines(text), func(l PrepLine) bool { return re.MatchString(l.Text) })
}

func readShaped(text string) (Page, bool) {
	var lines []string
	for _, l := range PrepLines(text) {
		lines = append(lines, l.Text)
	}
	return readText(text, detectLanguage("", lines))
}

// isRecipe is ReadText's verdict: a recipe has at least one ingredient line
// or one step.
func (p Page) isRecipe() bool {
	return len(p.Steps) > 0 || slices.ContainsFunc(p.Groups, func(g PageGroup) bool { return len(g.Lines) > 0 })
}

// readText reads text with lang for the amounts and promo, and says
// whether it is structured (ReadShape). Headings, step
// words and detail keys are structure and come from every table at once
// (anyLanguage), so German keys above English ingredients read too.
// readText("Suppe\nZutaten\n1 l Wasser\nZubereitung\nKochen.", german) has
// the ingredient "1 l Wasser" and the step "Kochen.".
func readText(text string, lang *language) (p Page, structured bool) {
	re, structure := lang.patterns(), anyLanguage.patterns()
	ingredientHeading, stepHeading, numbered := structure.ingredientHeading, structure.stepHeading, structure.numbered
	lines := PrepLines(text)
	start := 0
	for start < len(lines) && lines[start].Text == "" {
		start++
	}
	if start == len(lines) {
		return Page{}, false
	}
	body := lines[start:]
	// A text opening with a heading, or with a detail line that a line
	// right below continues, has no title; the editor asks. A detail-shaped
	// line with a blank line below is a title ("Kochzeit: 20 Minuten").
	detailBlock := isDetailLine(body[0].Text) && len(body) > 1 && body[1].Text != ""
	if !ingredientHeading.MatchString(body[0].Text) && !stepHeading.MatchString(body[0].Text) && !detailBlock {
		p.Title, body = body[0].Text, body[1:]
	}

	const (
		description = iota
		ingredients
		steps
	)
	section := description
	headed := false
	ingredientsHeaded, stepsMarked := false, false
	// Only a text without an ingredient heading has its block guessed, so a
	// "4 Portionen" line above "Zutaten" stays in the description.
	guess := !slices.ContainsFunc(body, func(l PrepLine) bool { return ingredientHeading.MatchString(l.Text) })
	var desc []string  // paragraphs, each its lines joined with spaces
	paragraph := false // the last description line was content, not a blank
	var step []string
	flush := func() {
		if len(step) > 0 {
			p.Steps = append(p.Steps, strings.Join(step, " "))
			step = nil
		}
	}
	found := 0 // ingredient lines read, for the unheaded block's end
	for _, pl := range body {
		l := pl.Text
		if hs, ok := hintLine(l); ok { // anywhere: a model may put it last
			for _, h := range hs {
				if !slices.Contains(p.Hints, h) {
					p.Hints = append(p.Hints, h)
				}
			}
			continue
		}
		switch {
		case ingredientHeading.MatchString(l):
			flush()
			section, headed = ingredients, true
			ingredientsHeaded = true
			continue
		case stepHeading.MatchString(l):
			flush()
			section, headed = steps, true
			stepsMarked = true
			continue
		case section == description && p.readDetail(l):
			continue
		case section == ingredients && headed && isGroupLine(l, re):
			p.Groups = append(p.Groups, PageGroup{Name: strings.TrimSpace(strings.TrimSuffix(l, ":"))})
			continue
		}
		if guess && section == description && l != "" && re.quantity.MatchString(l) {
			section = ingredients // no headings: a line starting with an amount opens the ingredients
		}
		switch section {
		case description:
			switch {
			case l == "":
				paragraph = false
			case paragraph:
				desc[len(desc)-1] += " " + l
			default:
				desc, paragraph = append(desc, l), true
			}
		case ingredients:
			if l == "" {
				if !headed && found > 0 {
					section = steps // no headings: the blank line after the block starts the steps
				}
				continue
			}
			if headed || !numbered.MatchString(l) {
				if len(p.Groups) == 0 {
					p.Groups = []PageGroup{{}} // lines before the first group line
				}
				g := &p.Groups[len(p.Groups)-1]
				g.Lines = append(g.Lines, l)
				found++
				break
			}
			section = steps // no headings: a numbered line ("1. Mix.", not "1.5 l") starts the steps
			fallthrough
		case steps:
			if l == "" {
				flush()
				continue
			}
			if pl.Bullet {
				flush()
			}
			if loc := numbered.FindStringIndex(l); loc != nil {
				flush()
				stepsMarked = true
				l = l[loc[1]:]
			}
			step = append(step, l)
		}
	}
	flush()
	var kept []string
	for _, d := range desc {
		if d = removePromo(d, lang); d != "" {
			kept = append(kept, d)
		}
	}
	p.Description = strings.Join(kept, "\n\n")
	p.Language = lang.tag
	return p, ingredientsHeaded && stepsMarked
}

// isDetailLine says whether l is a detail line "Key: value" with a key
// of any table.
func isDetailLine(l string) bool { return detailOf(l) != "" }

// isGroupLine says whether l names an ingredient group: it ends in ":" and
// starts with no amount ("Für den Teig:", not "2 EL Öl:").
func isGroupLine(l string, re *patterns) bool {
	return len(l) > 1 && strings.HasSuffix(l, ":") && !re.quantity.MatchString(l)
}

// readDetail reads l into p when it is a detail line "Key: value" with a
// key of any table, and says whether it was one. An unknown key ("Tipp:
// …") is no detail and stays in the description.
func (p *Page) readDetail(l string) bool {
	key, value, ok := strings.Cut(l, ":")
	if !ok {
		return false
	}
	key, value = strings.TrimSpace(key), strings.TrimSpace(value)
	switch l := anyLanguage; l.detailField(key) {
	case "servings":
		if m := firstInt.FindString(value); m != "" {
			if n, _ := strconv.Atoi(m); n > 0 { // "0" or "-" is no servings
				p.Servings = min(n, 99)
			}
		}
	case "prep":
		if m, ok := readDuration(value, l); ok && m > 0 {
			p.PrepMinutes = &m
		}
	case "cook":
		if m, ok := readDuration(value, l); ok && m > 0 {
			p.CookMinutes = &m
		}
	case "tags":
		for t := range strings.SplitSeq(value, ",") {
			if t = strings.TrimSpace(t); t != "" {
				p.Tags = append(p.Tags, t)
			}
		}
	case "source":
		var name []string
		for f := range strings.FieldsSeq(value) {
			if p.SourceURL == "" && (strings.HasPrefix(f, "https://") || strings.HasPrefix(f, "http://")) {
				p.SourceURL = f
			} else if !urlish(f) {
				name = append(name, f)
			}
		}
		p.SourceName = strings.Join(name, " ")
	default:
		return false
	}
	return true
}

// urlish says whether a word of a source line is a link, "(www.x.de)",
// "HTTPS://x" and "Blog:https://x" included: a source name never keeps
// one, since a page or a model may plant a link the member would follow.
func urlish(f string) bool {
	return strings.Contains(f, "://") || strings.Contains(strings.ToLower(f), "www.")
}

var durationPair = regexp.MustCompile(`^\s*(\d+(?:[.,]\d+)?)\s*(\pL+\.?)`)

// readDuration reads a time value in minutes from its first digit on, so
// any leading word ("etwa", "ca.", "about", "~") is skipped in every
// language: a bare whole number is minutes, else the leading run of
// number-unit pairs, units from lang's minuteWords and hourWords, from the
// larger unit to the smaller. It stops at anything else, "(" included, and
// at a second pair of the same unit; false when no digit or no pair leads.
// The sum is clamped to 0-1440.
// readDuration("1 Std. 30 Min. (davon 20 Min. Backzeit)", german) = 90.
func readDuration(v string, lang *language) (int, bool) {
	i := strings.IndexFunc(v, unicode.IsDigit)
	if i < 0 {
		return 0, false
	}
	v = v[i:]
	if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
		return min(n, 1440), true
	}
	total, last, ok := 0.0, math.MaxInt, false
	for {
		m := durationPair.FindStringSubmatch(v)
		if m == nil {
			break
		}
		unit := func(words []string) bool {
			return slices.ContainsFunc(words, func(w string) bool {
				return strings.EqualFold(w, m[2]) || strings.EqualFold(w, strings.TrimSuffix(m[2], "."))
			})
		}
		rank, factor := 0, 0.0
		switch {
		case unit(lang.hourWords):
			rank, factor = 2, 60
		case unit(lang.minuteWords):
			rank, factor = 1, 1
		}
		if rank == 0 || rank >= last {
			break
		}
		n, _ := strconv.ParseFloat(strings.Replace(m[1], ",", ".", 1), 64)
		total, last, ok = total+n*factor, rank, true
		v = v[len(m[0]):]
	}
	return int(math.Round(min(total, 1440))), ok
}
