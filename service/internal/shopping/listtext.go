package shopping

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/s-frei/rezepte/service/internal/recipe"

	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// ErrNoItems is returned for list text without a single item.
var ErrNoItems = errors.New("no items found")

// ErrTooManyItems is returned for list text of more than maxImportItems items.
var ErrTooManyItems = errors.New("too many items")

// LineError names the line (1-based, in the pasted text) whose name or note
// exceeds an item's limits; such a line is refused, never cut.
type LineError struct{ Line int }

func (e *LineError) Error() string { return fmt.Sprintf("line %d is too long", e.Line) }

const maxImportItems = 200

// listNameWords open the line that names a list, one per import language.
var listNameWords = recipeimport.ListWords()

var listNameRe = regexp.MustCompile(`(?i)^(` + strings.Join(listNameWords, "|") + `)\s*:\s*(.+)$`)

// ListText is a shopping list read from text: the name its first name line
// gives, if any, its items in order and, per item, the 1-based line of the
// text it came from.
type ListText struct {
	Name  string
	Items []recipe.Ingredient
	Lines []int
}

// ParseListText reads a pasted shopping list: the text is readied like a
// recipe (recipeimport.PrepLines: code fence, bullets, checkboxes, Markdown
// around a line), then every "Liste:"/"List:" line is skipped and the first
// names the list, a line without a leading amount that ends in ":" is a
// heading and skipped, a merged row "2 Stück + 200 g Zwiebeln" gives one item
// per amount, and every other line is one item split as ParseFree does.
func ParseListText(text string) (ListText, error) {
	var lt ListText
	named := false
	for _, p := range recipeimport.PrepLines(text) {
		line := p.Text
		if line == "" {
			continue
		}
		if m := listNameRe.FindStringSubmatch(line); m != nil {
			if !named {
				lt.Name, named = strings.TrimSpace(m[2]), true
			}
			continue
		}
		items, cut := listLine(line)
		if cut {
			return ListText{}, &LineError{Line: p.Line}
		}
		for range items {
			lt.Lines = append(lt.Lines, p.Line)
		}
		if lt.Items = append(lt.Items, items...); len(lt.Items) > maxImportItems {
			return ListText{}, ErrTooManyItems
		}
	}
	if len(lt.Items) == 0 {
		return ListText{}, ErrNoItems
	}
	return lt, nil
}

// Line shapes the recipe split misreads: a list number ("1. Milch",
// "2) Butter"), a count with a times sign ("6x Eier"), and a number glued to
// a word that is no unit ("7up").
var (
	listNumberRe = regexp.MustCompile(`^\d+[.)]\s+`)
	timesRe      = regexp.MustCompile(`^(\d+)\s*[x×]\s+(\D)`)
	gluedRe      = regexp.MustCompile(`^\d+(?:[.,]\d+)?\pL`)
)

// listLine reads one line: none for a heading, one item per part of a merged
// row, else one item. The bool reports a name or note over its limit.
func listLine(line string) ([]recipe.Ingredient, bool) {
	line = timesRe.ReplaceAllString(listNumberRe.ReplaceAllString(line, ""), "$1 $2")
	whole, cut := splitFree(line)
	// The whole line is the name when the split cannot be right: "7up" is
	// no 7 × "up", and "Milch, 2 Packungen Butter, Klopapier" is a comma
	// list, not Milch with a note that reads as an item of its own.
	if (whole.Quantity != nil && whole.Unit == nil && gluedRe.MatchString(line)) || (whole.Quantity == nil && whole.Note != nil && noteIsItem(*whole.Note)) {
		whole, cut = recipe.Ingredient{Name: line}, utf8.RuneCountInString(line) > recipeimport.MaxName
	}
	if whole.Quantity == nil && strings.HasSuffix(line, ":") {
		return nil, false
	}
	parts := strings.Split(line, " + ")
	if whole.Quantity == nil || len(parts) < 2 {
		return []recipe.Ingredient{whole}, cut
	}
	last, lastCut := splitFree(parts[len(parts)-1])
	if last.Quantity == nil {
		return []recipe.Ingredient{whole}, cut
	}
	// Each amount before the last borrows its name: "2 Stück" + " Zwiebeln".
	items := make([]recipe.Ingredient, 0, len(parts))
	for _, part := range parts[:len(parts)-1] {
		p, _ := splitFree(part + " " + last.Name)
		if p.Quantity == nil || p.Name != last.Name || p.Note != nil {
			return []recipe.Ingredient{whole}, cut
		}
		p.Note = last.Note
		items = append(items, p)
	}
	return append(items, last), lastCut
}

// noteIsItem reports a note that reads as an item with an amount and a
// plausible name: "2 Packungen Butter", but not "1,5 %" or "6 Stück".
func noteIsItem(note string) bool {
	it, _ := recipeimport.SplitItem(note)
	return it.Quantity != nil && recipeimport.PlausibleName(it.Name)
}

// Words a list line's name and note stay within: "1 Glas Kapern", "Zahnpasta",
// "2 l Milch, 1,5 %". A longer one reads as a sentence, a wish rather than
// an item.
const (
	itemNameWords = 4
	itemNoteWords = 5
)

// ListShape says whether text is laid out as a list already: ParseListText
// takes it and every item names a thing in a few words. False for rambling
// or dictated text ("we need milk, two packs of butter, something for pasta
// tonight"), which ParseListText would still take as one long item; an AI
// can turn it into a list. ListShape("Milch\n6 Eier") is true.
func ListShape(text string) bool {
	lt, err := ParseListText(text)
	if err != nil {
		return false
	}
	for _, it := range lt.Items {
		if len(strings.Fields(it.Name)) > itemNameWords || (it.Note != nil && len(strings.Fields(*it.Note)) > itemNoteWords) {
			return false
		}
	}
	return true
}
