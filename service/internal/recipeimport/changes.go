package recipeimport

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/s-frei/rezepte/service/internal/recipe"
)

// RefineFields are the recipe fields an AI refine answer changes; an absent
// one stays as it is.
type RefineFields struct {
	Title       *string `json:"title,omitempty"`
	Description *string `json:"description,omitempty"`
	Servings    *int    `json:"servings,omitempty"`
	PrepMinutes *int    `json:"prepMinutes,omitempty"`
	CookMinutes *int    `json:"cookMinutes,omitempty"`
	SourceName  *string `json:"sourceName,omitempty"`
}

// RefineIngredient is one change to an ingredient row. Group and
// Ingredient index the sent recipe: the row a change or delete names, the
// row an add goes after (-1: the group's start). An add with NewGroup goes
// into a group of that name created after Group (-1: before the first
// group, for an add at the section's start when that group has a name;
// an unnamed first group keeps it after itself). Check says the line split
// unsure or was cut; Line keeps it for the editor to ask. Related, on an
// add, is the row of its group whose name it holds or is held by
// (relatedName), which the answer also deletes: the member picks the old
// row, the new line or both.
type RefineIngredient struct {
	Op         string             `json:"op" enum:"add,change,delete"`
	Group      int                `json:"group"`
	Ingredient int                `json:"ingredient"`
	NewGroup   *string            `json:"newGroup,omitempty"`
	Value      *recipe.Ingredient `json:"value,omitempty"`
	Line       string             `json:"line,omitempty"`
	Check      bool               `json:"check"`
	Related    *int               `json:"related,omitempty" doc:"On an add after a row: that row, by index in its group, whose name the add holds or is held by (Mehl and Weizenmehl) and which the answer deletes; the review offers the old row, the new line or both"`
}

// RefineStep is one change to a step: Step indexes the sent recipe's steps,
// the step an add goes after (-1: first).
type RefineStep struct {
	Op   string  `json:"op" enum:"add,change,delete"`
	Step int     `json:"step"`
	Text *string `json:"text,omitempty"`
}

// RefineTag adds or removes one tag. Asked, on a delete, says the
// member asked for it; ReadRefine sets it.
type RefineTag struct {
	Op    string `json:"op" enum:"add,delete"`
	Tag   string `json:"tag"`
	Asked bool   `json:"asked,omitempty" doc:"On a delete: the member asked for it, with removalsAsked and a note that names the tag; the review then starts it taken, else kept"`
}

// RefineAnswer is what ReadOps read from an AI refine answer.
// Unreadable counts the changes it could not apply.
type RefineAnswer struct {
	Fields      RefineFields       `json:"fields"`
	Ingredients []RefineIngredient `json:"ingredients" nullable:"false"`
	Steps       []RefineStep       `json:"steps" nullable:"false"`
	Tags        []RefineTag        `json:"tags" nullable:"false"`
	Unreadable  int                `json:"unreadable"`
	Hints       []string           `json:"hints,omitempty" nullable:"false" enum:"unreadable,estimated" doc:"What the answer noticed about itself, absent when nothing. unreadable: parts could not be read; estimated: amounts were converted or estimated"`
	OtherRecipe bool               `json:"otherRecipe,omitempty" doc:"The photos, sent without a note, seem to show another recipe: the answer renamed this titled recipe to another dish, and keeps no change"`
	// RemovalsAsked: the member asked for the deletes, so the review
	// starts them taken; ReadRefine sets it.
	RemovalsAsked bool `json:"removalsAsked,omitempty" doc:"The member asked for the deletes: the refine had a note and no pages, or imported pages into a near-empty recipe. The review then starts each row's and step's delete taken, and a related add on its new line alone; a tag's delete only when asked"`
}

var thinkBlock = regexp.MustCompile(`(?s)<think>.*?</think>`)

// change is one change of an answer, before it is checked against the
// sent recipe: kind "i" (ingredient n), "s" (step n) or "f" (field). An
// add changes nothing another change could contradict.
type change struct {
	kind, field, op, text string
	n                     int
	group                 string // an ingredient add's new group
	related               int    // an ingredient add's related row (RefineIngredient.Related), 0 none
}

// key names what c changes, for changes that contradict each other.
func (c change) key() string { return c.kind + c.field + strconv.Itoa(c.n) }

// RefineFieldIDs are the ids of a recipe's details in a refine answer;
// readField reads each.
var RefineFieldIDs = []string{"title", "description", "servings", "prep", "cook", "tags", "source"}

// lineID is an ingredient or step id, "i3" or "s0": its kind and number.
var lineID = regexp.MustCompile(`^([is])(\d+)$`)

// writtenID is the id WriteText puts before a line, "[i1] " or "[servings] ".
var writtenID = regexp.MustCompile(`^\[[a-z]+\d*\] `)

// groupMark opens a group name's line in WriteText; an add's group may
// carry it back.
const groupMark = "[group]"

// placeholder is a slot of refine.tmpl's examples ("<number>", "<the whole
// new line>") opening a line, which a small model copies instead of
// filling. Only at the start: "Bei <b>starker</b> Hitze" is the member's.
var placeholder = regexp.MustCompile(`^\s*<\p{L}[\p{L}' ]*>`)

// op is one change as the refine answer writes it.
type op struct {
	Op    string `json:"op"`
	ID    string `json:"id"`
	Group string `json:"group"`
	Text  string `json:"text"`
}

// decodeOps reads the answer's ops: the JSON object {"changes": [...]}
// that the schema asks for, with <think> and prose around it ignored. A
// provider that does not enforce the schema may answer the list alone,
// under another key or one level deeper (wrapped), or the ops one after
// another, lists and ops mixed, which read the same.
// Prose between them is skipped as jsonStart skips it before the first;
// JSON that breaks fails the answer whole, wherever it starts. An op that
// is no object of strings counts as bad. No JSON at all is
// ErrNoRecipeInText; an empty answer is no op.
func decodeOps(answer string) (ops []op, bad int, err error) {
	text := strings.TrimSpace(thinkBlock.ReplaceAllString(answer, ""))
	if text == "" {
		return nil, 0, nil
	}
	start := jsonStart(text)
	if start < 0 {
		return nil, 0, ErrNoRecipeInText
	}
	var raws []json.RawMessage
	for start >= 0 {
		var v json.RawMessage
		dec := json.NewDecoder(strings.NewReader(text[start:]))
		if dec.Decode(&v) != nil { // JSON that breaks, never prose
			return nil, 0, ErrNoRecipeInText
		}
		// Only "{" or "[" starts the next op, never prose like "1 change made."
		start += int(dec.InputOffset())
		if next := jsonStart(text[start:]); next >= 0 {
			start += next
		} else {
			start = -1
		}
		var w struct {
			Changes []json.RawMessage `json:"changes"`
		}
		inner := wrapped(v)
		switch {
		case v[0] == '[':
			var list []json.RawMessage
			if json.Unmarshal(v, &list) != nil {
				bad++
			}
			raws = append(raws, list...)
		case json.Unmarshal(v, &w) == nil && w.Changes != nil:
			raws = append(raws, w.Changes...)
		case inner != nil:
			raws = append(raws, inner...)
		default:
			raws = append(raws, v)
		}
	}
	for _, r := range raws {
		var o op
		if json.Unmarshal(r, &o) != nil || o.Op == "" {
			bad++
			continue
		}
		ops = append(ops, o)
	}
	return ops, bad, nil
}

// wrapped is the ops of an object whose one key holds them under another
// name than "changes", directly or one object deeper: {"ops": [...]},
// {"result": {"changes": [...]}}. No op has a single key whose value is a
// list, so it never takes an op apart. An empty list is no wrapper:
// only {"changes": []} says there is nothing to change. Anything else is
// nil.
func wrapped(v json.RawMessage) []json.RawMessage {
	for range 2 {
		var m map[string]json.RawMessage
		if json.Unmarshal(v, &m) != nil || len(m) != 1 {
			return nil
		}
		for _, inner := range m {
			v = inner
		}
		var list []json.RawMessage
		if json.Unmarshal(v, &list) == nil && len(list) > 0 {
			return list
		}
	}
	return nil
}

// jsonStart is the index of the first "{" or "[" in text where JSON
// begins. A bracket is skipped only when it opens prose: the decoder
// fails inside its first token ("[i3]", "{the bacon}", "[1 EL Mehl"), or
// it decodes to no answer shape ("[1]"). One that starts as JSON and
// breaks later is the start, so a broken answer fails whole instead of
// losing its broken op. -1 when none is left.
// jsonStart(`I'll change [i3]: {"op":"remove"`) = 18.
func jsonStart(text string) int {
	for i := 0; ; i++ {
		j := strings.IndexAny(text[i:], "{[")
		if j < 0 {
			return -1
		}
		i += j
		var v json.RawMessage
		err := json.NewDecoder(strings.NewReader(text[i:])).Decode(&v)
		se, syntax := errors.AsType[*json.SyntaxError](err)
		switch {
		case err == nil:
			if v[0] == '{' || strings.ContainsAny(strings.TrimLeft(string(v[1:]), " \t\r\n")[:1], "{]") {
				return i
			}
		case !syntax || int(se.Offset) > strings.IndexAny(text[i+1:]+",", ",:]}")+1:
			return i
		}
	}
}

// PartialOps is the part of a refine answer still being written that
// ReadOps reads: up to its last complete op, with the brackets left open
// closed, so half an op is never read; "" before the first op. words
// counts the words of the ops' texts so far, the one being written too.
// PartialOps(`{"changes":[{"op":"remove","id":"i2"},{"op":"replace","id":"s1","text":"Kurz rü`)
// = `{"changes":[{"op":"remove","id":"i2"}]}`, 2.
func PartialOps(answer string) (complete string, words int) {
	text := thinkBlock.ReplaceAllString(answer, "")
	start := jsonStart(text)
	if start < 0 {
		return "", 0
	}
	var open []byte // the brackets open at i
	var s []byte    // the string being read
	key := ""       // the object key last read
	inStr, esc, isKey, wantKey := false, false, false, false
	for i := start; i < len(text); i++ {
		c := text[i]
		if inStr {
			switch {
			case esc:
				esc = false
				if c == 'n' || c == 't' || c == 'r' {
					c = ' '
				}
				s = append(s, c)
			case c == '\\':
				esc = true
			case c == '"':
				inStr = false
				if isKey {
					key = string(s)
				} else if key == "text" {
					words += len(strings.Fields(string(s)))
				}
			default:
				s = append(s, c)
			}
			continue
		}
		switch c {
		case '"':
			inStr, isKey, s = true, wantKey, s[:0]
		case ':':
			wantKey = false
		case ',':
			wantKey = len(open) > 0 && open[len(open)-1] == '{'
		case '{', '[':
			open, wantKey = append(open, c), c == '{'
		case '}', ']':
			if len(open) == 0 {
				return complete, words // a stray bracket: nothing past it is JSON
			}
			open, wantKey = open[:len(open)-1], false
			// An op ends: a list item, or a bare op.
			if c == '}' && (len(open) == 0 || open[len(open)-1] == '[') {
				var b strings.Builder
				b.WriteString(text[start : i+1])
				for _, o := range slices.Backward(open) {
					b.WriteByte(o + 2) // '[' + 2 = ']', '{' + 2 = '}'
				}
				complete = b.String()
			}
		}
	}
	if inStr && !isKey && key == "text" {
		words += len(strings.Fields(string(s)))
	}
	return complete, words
}

// ReadOps reads an AI refine answer of {"op","id","group","text"} ops
// against sent, the recipe as WriteText sent it with ids (i1… and s1…
// across all groups, i0 and s0 a section's start, RefineFieldIDs for the
// details), into the changes the member reviews. A detail line on a
// line's id ("Tags: pasta" on i4) changes the detail. An unknown id, an op
// that does not fit its id, changes that contradict each other on one id
// and adds past the limits count as unreadable, never as a guess, and so
// does a line or group that opens with a prompt placeholder ("<number>"),
// each such line of an add on its own; the
// limits count the sent recipe, since the member may keep a row the answer
// deletes. An empty answer is an empty RefineAnswer; one without JSON is
// ErrNoRecipeInText.
func ReadOps(answer string, sent recipe.Input) (RefineAnswer, error) {
	ops, bad, err := decodeOps(answer)
	if err != nil {
		return RefineAnswer{}, err
	}
	groups := map[string]bool{}
	last := map[string]int{} // a group's name → the id of its last row
	var rowGroup []string    // each id's group's name, from i0
	for i, g := range sent.IngredientGroups {
		name := strings.ToLower(recipe.Deref(g.Name))
		groups[name] = true
		if i == 0 {
			rowGroup = append(rowGroup, name)
		}
		for range g.Ingredients {
			rowGroup = append(rowGroup, name)
		}
		if _, ok := last[name]; !ok && len(g.Ingredients) > 0 {
			last[name] = len(rowGroup) - 1
		}
	}
	opened := map[string]int{} // a new group's name → the id it is opened after
	var cs []change
	for _, o := range ops {
		if o.Op != "remove" && placeholder.MatchString(o.Group) {
			bad++
			continue
		}
		lines := []string{collapse(o.Text)}
		if strings.HasPrefix(o.Op, "add_") {
			lines = nil
			for l := range strings.SplitSeq(o.Text, "\n") {
				if l = collapse(l); l != "" {
					lines = append(lines, l)
				}
			}
		}
		if o.Op != "remove" { // a remove's text is never read
			n := len(lines)
			lines = slices.DeleteFunc(lines, placeholder.MatchString)
			if bad += n - len(lines); n > 0 && len(lines) == 0 {
				continue
			}
		}
		if slices.Contains(RefineFieldIDs, o.ID) {
			if o.Op != "replace" {
				bad++
				continue
			}
			cs = append(cs, change{kind: "f", field: o.ID, op: "change", text: fieldText(o.ID, lines[0])})
			continue
		}
		m := lineID.FindStringSubmatch(o.ID)
		if m == nil {
			bad++
			continue
		}
		n, _ := strconv.Atoi(m[2])
		c := change{kind: m[1], n: n}
		// A detail line ("Tags: pasta, weeknight") on a line's id changes
		// that detail, never a row (gemma4:e4b put a tag on i4, refine 69);
		// the op's other lines stay rows. A step keeps its "Vorbereitung:
		// Ofen vorheizen.", as readText keeps one among the steps.
		if o.Op != "remove" {
			var kept []string
			for _, l := range lines {
				f := detailOf(l)
				if f == "" || c.kind == "s" && (f == "prep" || f == "cook") {
					kept = append(kept, l)
					continue
				}
				cs = append(cs, change{kind: "f", field: f, op: "change", text: fieldText(f, l)})
			}
			if len(kept) == 0 && len(lines) > 0 {
				continue
			}
			lines = kept
		}
		if c.kind == "s" { // a model copies the page's "1." / "Schritt 3:" the app numbers itself, dropped as readText does
			numbered := anyLanguage.patterns().numbered
			for i, l := range lines {
				if loc := numbered.FindStringIndex(l); loc != nil {
					lines[i] = l[loc[1]:]
				}
			}
		}
		switch {
		case o.Op == "replace":
			c.op, c.text = "change", lines[0]
		case o.Op == "remove":
			c.op = "delete"
		case o.Op == "add_ingredient" && c.kind == "i", o.Op == "add_step" && c.kind == "s":
			c.op = "add"
			g := strings.TrimSuffix(strings.TrimSpace(strings.TrimPrefix(collapse(o.Group), groupMark)), ":")
			// An existing group the id's row is not in: the add goes at its end.
			if end, ok := last[strings.ToLower(g)]; c.kind == "i" && g != "" && ok && n < len(rowGroup) && rowGroup[n] != strings.ToLower(g) {
				c.n = end
			}
			if c.kind == "i" && g != "" && !groups[strings.ToLower(g)] && !ingredientsHeading(g) {
				if at, ok := opened[strings.ToLower(g)]; ok {
					c.n = at
				} else {
					opened[strings.ToLower(g)] = n
				}
				c.group = g
			}
			if len(lines) == 0 {
				lines = []string{""} // an add without text: unreadable below
			}
			for _, l := range lines {
				c.text = l
				cs = append(cs, c)
			}
			continue
		default:
			bad++
			continue
		}
		cs = append(cs, c)
	}
	out := readAnswer(cs, sent)
	out.Unreadable += bad
	return out, nil
}

func collapse(s string) string { return strings.Join(strings.Fields(s), " ") }

// detailOf is the field of l when it is a detail line "Key: value" with a
// key of any table, else "".
func detailOf(l string) string {
	k, _, ok := strings.Cut(l, ":")
	if !ok {
		return ""
	}
	return anyLanguage.detailField(strings.TrimSpace(k))
}

// fieldText is a detail's new value as readField reads it: without the
// detail's key a model may repeat ("Titel: Rouladen"), the tags joined by
// ", ". A number reads from its first digit (readDuration, firstInt), so
// "Vorbereitungszeit: 30 Minuten" and a bare "30" need nothing here.
func fieldText(field, text string) string {
	if k, v, ok := strings.Cut(text, ":"); ok && anyLanguage.detailField(strings.TrimSpace(k)) == field {
		text = strings.TrimSpace(v)
	}
	return fieldValue(field, text)
}

// ReadImport reads the answer to a refine of a near-empty recipe, which
// is asked as an import: the whole recipe the answer writes, read as an
// import (readText), becomes adds at the start of each section and the
// details it states (a servings or time line without a digit states
// none), its tags joined to the sent ones. Every line the recipe had
// gets a remove, since the page's recipe replaces it, unless a page line
// names it the same (pairRows); the member reviews each. An unnamed group, or one named as sent's first, goes into the
// first group, any other is a new group. Its hint line is the answer's
// hints (hintLine). An empty answer or code block (the pages hold no
// recipe) is an empty RefineAnswer; text without an ingredient or a step,
// or a block that never closes, is ErrNoRecipeInText.
func ReadImport(answer string, sent recipe.Input) (RefineAnswer, error) {
	text := thinkBlock.ReplaceAllString(answer, "")
	if OpenFence(text) {
		return RefineAnswer{}, ErrNoRecipeInText
	}
	lang := langOf(sent)
	var cs []change
	nonBlank := false
	for _, l := range PrepLines(text) {
		nonBlank = nonBlank || l.Text != ""
		if k, v, ok := strings.Cut(l.Text, ":"); ok && strings.TrimSpace(v) != "" {
			if f := anyLanguage.detailField(strings.TrimSpace(k)); f != "" {
				if (f == "servings" || f == "prep" || f == "cook") && !strings.ContainsAny(v, "0123456789") {
					continue // "Portionen: -" is no number, as readDetail reads it
				}
				if f == "tags" { // a tag the answer leaves out stays
					v = strings.Join(append(slices.Clone(sent.Tags), v), ",")
				}
				cs = append(cs, change{kind: "f", field: f, op: "change", text: fieldValue(f, v)})
			}
		}
	}
	p, _ := readText(text, lang)
	if len(p.Steps) == 0 && !slices.ContainsFunc(p.Groups, func(g PageGroup) bool { return len(g.Lines) > 0 }) {
		if nonBlank {
			return RefineAnswer{}, ErrNoRecipeInText
		}
		return readAnswer(nil, sent), nil
	}
	if p.Title != "" {
		cs = append(cs, change{kind: "f", field: "title", op: "change", text: p.Title})
	}
	if p.Description != "" {
		cs = append(cs, change{kind: "f", field: "description", op: "change", text: p.Description})
	}
	first := ""
	if len(sent.IngredientGroups) > 0 {
		first = recipe.Deref(sent.IngredientGroups[0].Name)
	}
	for _, g := range p.Groups {
		name := g.Name
		if strings.EqualFold(name, first) {
			name = ""
		}
		for _, l := range g.Lines {
			cs = append(cs, change{kind: "i", op: "add", text: l, group: name})
		}
	}
	for _, s := range p.Steps {
		cs = append(cs, change{kind: "s", op: "add", text: s})
	}
	n := 0
	for _, g := range sent.IngredientGroups {
		for range g.Ingredients {
			n++
			cs = append(cs, change{kind: "i", op: "delete", n: n})
		}
	}
	out := readAnswer(pairRows(cs, sent, lang), sent)
	out.Hints = p.Hints
	return out, nil
}

// pairRows pairs the page's lines outside a named page group with the
// one row a near-empty recipe has, which cs deletes, by name alone and in
// any language. A line in a named page group never pairs: it stays an add
// in its group and the row its delete, so the recipe reads as printed.
// The add that names the row the same (sameName), the closest, never one
// of a tie, becomes a change of the row without its delete. Else the one
// add related to it (relatedName) goes after the row and names it
// (related), the delete kept: the member chooses, "Mehl" and "Weizenmehl"
// are never merged silently. Either way the adds the page lists after the
// pair into the first group follow the row, so the recipe keeps the page's
// order. Any other recipe (refineImports sends none) stays as it is.
func pairRows(cs []change, sent recipe.Input, lang *language) []change {
	var row recipe.Ingredient
	first, rows := false, 0
	for g, grp := range sent.IngredientGroups {
		if rows += len(grp.Ingredients); rows == 1 && len(grp.Ingredients) == 1 {
			row, first = grp.Ingredients[0], g == 0
		}
	}
	if rows != 1 {
		return cs
	}
	cs = unique(cs) // a line the page lists twice is one line, never a tie with itself
	// best is the one add match puts closest to the row, -1 for none or a tie.
	best := func(match func(name string) int) int {
		at, least, tie := -1, -1, false
		for i, c := range cs {
			if c.kind != "i" || c.op != "add" || c.group != "" {
				continue
			}
			v, _ := parseLine(c.text, lang)
			switch d := match(v.Name); {
			case d < 0:
			case least < 0 || d < least:
				at, least, tie = i, d, false
			case d == least:
				tie = true
			}
		}
		if tie {
			return -1
		}
		return at
	}
	// pair puts the add at i and the first group's adds after it behind the row.
	pair := func(i int) {
		for j := i; first && j < len(cs); j++ {
			if cs[j].kind == "i" && cs[j].op == "add" && cs[j].group == "" {
				cs[j].n = 1
			}
		}
		cs[i].n = 1
	}
	if i := best(func(name string) int { return sameName(row.Name, name) }); i >= 0 {
		pair(i)
		cs[i].op = "change"
		return slices.DeleteFunc(cs, func(c change) bool { return c.kind == "i" && c.op == "delete" })
	}
	if i := best(func(name string) int {
		if relatedName(row.Name, name) {
			return 0
		}
		return -1
	}); i >= 0 {
		pair(i)
		cs[i].related = 1
	}
	return cs
}

// langOf is the table of sent's language, every table at once on a tie.
func langOf(sent recipe.Input) *language {
	if l := byTag(LanguageOf(sent)); l != nil {
		return l
	}
	return anyLanguage
}

// readAnswer checks cs against sent: an exact duplicate counts once,
// different changes on one key contradict each other and are all
// unreadable, and the rest is read by section.
func readAnswer(cs []change, sent recipe.Input) RefineAnswer {
	out := RefineAnswer{Ingredients: []RefineIngredient{}, Steps: []RefineStep{}, Tags: []RefineTag{}}
	cs = unique(cs)
	contradicted := map[string]bool{}
	for i, c := range cs {
		if c.op != "add" && slices.ContainsFunc(cs[i+1:], func(d change) bool { return d.key() == c.key() && d.op != "add" }) {
			contradicted[c.key()] = true
		}
	}
	var keep []change
	for _, c := range cs {
		if c.op != "add" && contradicted[c.key()] {
			out.Unreadable++
		} else {
			keep = append(keep, c)
		}
	}
	lang := langOf(sent)
	keep = dropEchoes(keep, sent, lang)
	out.readIngredients(keep, sent, lang)
	out.readSteps(keep, sent)
	for _, c := range keep {
		if c.kind == "f" && !out.readField(c, sent) {
			out.Unreadable++
		}
	}
	return out
}

// unique is cs with each exact duplicate once, in cs's order.
func unique(cs []change) []change {
	var out []change
	for _, c := range cs {
		if !slices.Contains(out, c) {
			out = append(out, c)
		}
	}
	return out
}

// readIngredients reads the ingredient changes against sent's rows.
func (a *RefineAnswer) readIngredients(cs []change, sent recipe.Input, lang *language) {
	type row struct{ g, i int }
	var rows []row
	size := make([]int, max(1, len(sent.IngredientGroups))) // no group: an add opens the first
	for g, grp := range sent.IngredientGroups {
		for i := range grp.Ingredients {
			rows = append(rows, row{g, i})
		}
		size[g] = len(grp.Ingredients)
	}
	groups := len(sent.IngredientGroups)
	newGroups := map[string]int{} // "<anchor>/<name>" -> rows added
	for _, c := range cs {
		if c.kind != "i" {
			continue
		}
		if (c.n < 1 || c.n > len(rows)) && (c.op != "add" || c.n != 0) {
			a.Unreadable++
			continue
		}
		at := row{0, -1}
		if c.n > 0 {
			at = rows[c.n-1]
		}
		r := RefineIngredient{Op: c.op, Group: at.g, Ingredient: at.i}
		if c.op != "delete" {
			v, sure := parseLine(c.text, lang)
			if v.Name == "" {
				a.Unreadable++
				continue
			}
			if _, cut := splitLine(c.text, lang); !sure || cut {
				r.Check, r.Line = true, c.text
			}
			r.Value = &v
		}
		if c.op == "add" {
			if c.related > 0 {
				r.Related = &rows[c.related-1].i
			}
			if c.group != "" {
				k := strconv.Itoa(c.n) + "/" + c.group
				added, exists := newGroups[k]
				if !exists && groups == maxGroups || added == maxIngredients {
					a.Unreadable++
					continue
				}
				if !exists {
					groups++
				}
				newGroups[k] = added + 1
				name, _ := Cut(c.group, maxGroupName)
				r.NewGroup = &name
				// At the start, before the first group only when that one has a name: an
				// unnamed first group shows no heading, so its rows would read as the new group's.
				if c.n == 0 && len(sent.IngredientGroups) > 0 && recipe.Deref(sent.IngredientGroups[0].Name) != "" {
					r.Group = -1
				}
			} else {
				if size[at.g] == maxIngredients {
					a.Unreadable++
					continue
				}
				size[at.g]++
			}
		}
		a.Ingredients = append(a.Ingredients, r)
	}
}

// sameIngredient says whether a and b read alike, their words compared
// as lineKey compares them and a count unit as no unit ("1 Stück Zwiebel"
// and "1 Zwiebel"). Never by sameName: a replace that fixes a typo or a
// plural is a change, not an echo.
func sameIngredient(a, b recipe.Ingredient) bool {
	eq := func(x, y *string) bool { return lineKey(recipe.Deref(x)) == lineKey(recipe.Deref(y)) }
	unit := func(u *string) *string {
		if slices.Contains(anyLanguage.countUnits, lineKey(recipe.Deref(u))) {
			return nil
		}
		return u
	}
	return eq(&a.Name, &b.Name) && eq(unit(a.Unit), unit(b.Unit)) && eq(a.Note, b.Note) &&
		(a.Quantity == nil) == (b.Quantity == nil) && (a.Quantity == nil || *a.Quantity == *b.Quantity)
}

// marks folds the quotes and dashes a model or a page spells either way.
var marks = strings.NewReplacer("„", `"`, "“", `"`, "”", `"`, "«", `"`, "»", `"`, "‚", "'", "‘", "'", "’", "'", "–", "-", "—", "-", "‐", "-")

// lineKey is a line as an echo is compared, the import's preparation
// (PrepLines) undone: spaces collapsed, quotes and dashes folded, a
// leading bullet and trailing punctuation gone. lineKey("- Den Teig
// „locker“ rühren.") = `Den Teig "locker" rühren`.
func lineKey(s string) string {
	s = collapse(marks.Replace(s))
	for _, b := range []string{"- ", "* ", "• "} {
		s = strings.TrimPrefix(s, b)
	}
	return strings.TrimRight(s, " .,;:!")
}

// dropEchoes drops the line changes in cs that only say again what the
// recipe keeps: a replace or add whose text is a line of its section (an
// ingredient of the same group), or a run of steps in a row, that the
// answer neither changes nor removes, or the replace's own line. A model
// that copies a page beside the recipe answers such echoes under shifted
// ids (s1 with s2's text, s2 with s3's …) or with two split steps joined.
// Dropping repeats until none is left, so a shifted run drops whole while
// a swap of two steps, or a merge that removes the merged step, stays.
func dropEchoes(cs []change, sent recipe.Input, lang *language) []change {
	type row struct{ g, i int }
	var rows []row
	for g, grp := range sent.IngredientGroups {
		for i := range grp.Ingredients {
			rows = append(rows, row{g, i})
		}
	}
	touched := map[string]bool{} // the lines the answer changes or removes
	for _, c := range cs {
		if c.kind != "f" && c.op != "add" {
			touched[c.key()] = true
		}
	}
	kept := func(c change, n int) bool {
		return n == c.n && c.op == "change" || !touched[change{kind: c.kind, n: n}.key()]
	}
	// A run's lineKey is its steps' folded texts joined, the bullet trimmed
	// off the first and the punctuation off the last: each step is folded
	// once, and a run stops once it is longer than the key, so a long
	// recipe reads in time.
	folded := make([]string, len(sent.Steps))
	for i, st := range sent.Steps {
		folded[i] = collapse(marks.Replace(st.Text))
	}
	echo := func(c change) bool {
		switch {
		case c.kind == "s":
			key := lineKey(c.text)
			for from := 1; from <= len(sent.Steps); from++ {
				run := ""
				for to := from; to <= len(sent.Steps) && kept(c, to); to++ {
					if folded[to-1] != "" {
						run = strings.TrimSpace(run + " " + folded[to-1])
					}
					got := lineKey(run)
					if got == key {
						return true
					}
					if len(got) > len(key) {
						break
					}
				}
			}
		case c.kind == "i" && c.group == "" && c.n <= len(rows):
			v, _ := parseLine(lineKey(c.text), lang)
			g := 0
			if c.n > 0 {
				g = rows[c.n-1].g
			}
			for n, r := range rows {
				if r.g == g && kept(c, n+1) && v.Name != "" && sameIngredient(v, sent.IngredientGroups[r.g].Ingredients[r.i]) {
					return true
				}
			}
		}
		return false
	}
	// A drop only frees lines, so the order of the drops never changes the
	// result; from the back, a shifted run drops whole in one pass.
	for dropped := true; dropped; {
		dropped = false
		for i, c := range slices.Backward(cs) { // a delete at i moves only what came after
			if c.kind != "f" && c.op != "delete" && echo(c) {
				cs = slices.Delete(cs, i, i+1)
				if c.op == "change" {
					delete(touched, c.key())
				}
				dropped = true
			}
		}
	}
	return cs
}

// readSteps reads the step changes against sent's steps.
func (a *RefineAnswer) readSteps(cs []change, sent recipe.Input) {
	size := len(sent.Steps)
	for _, c := range cs {
		if c.kind != "s" {
			continue
		}
		text, _ := Cut(strings.TrimSpace(c.text), maxStep)
		switch {
		case c.n > len(sent.Steps) || c.n < 1 && (c.op != "add" || c.n != 0),
			c.op != "delete" && text == "",
			c.op == "add" && size == maxSteps:
			a.Unreadable++
			continue
		case c.op == "add":
			size++
		}
		s := RefineStep{Op: c.op, Step: c.n - 1}
		if c.op != "delete" {
			s.Text = &text
		}
		a.Steps = append(a.Steps, s)
	}
}

// fieldValue is a field line's value as compared with another line on
// the same field: spaces collapsed, tags joined by ", ", so "Portionen:6"
// and "Portionen: 6" say the same.
func fieldValue(field, value string) string {
	if field != "tags" {
		return collapse(value)
	}
	var tags []string
	for t := range strings.SplitSeq(value, ",") {
		if t = collapse(t); t != "" {
			tags = append(tags, t)
		}
	}
	return strings.Join(tags, ", ")
}

// readField reads one field change, its value in c.text, into a and says
// whether it read; a value equal to the one sent reads as no change, a
// title or description compared with its spaces collapsed, as WriteText
// sends it, and so does an empty time the recipe lacks, as WriteText
// sends "[prep] Vorbereitung:". A blank title does not read: a recipe
// needs one. A source line's name is the whole new name; a URL in it is
// never taken (a page may plant one), so the stored link stays.
func (a *RefineAnswer) readField(c change, sent recipe.Input) bool {
	value := c.text
	switch {
	case c.field == "title" && value == "":
		return sent.Title == ""
	case c.field == "prep" && value == "" && sent.PrepMinutes == nil,
		c.field == "cook" && value == "" && sent.CookMinutes == nil:
		return true
	}
	var p Page
	if c.field != "title" && c.field != "description" && !p.readDetail(anyLanguage.detailKeys[c.field][0]+": "+value) {
		return false
	}
	set := func(dst **string, v, was string, n int) {
		if v, _ = Cut(v, n); collapse(v) != collapse(was) {
			*dst = &v
		}
	}
	setInt := func(dst **int, v *int, was *int) bool {
		if v == nil {
			return false
		}
		if was == nil || *v != *was {
			*dst = v
		}
		return true
	}
	switch c.field {
	case "title":
		set(&a.Fields.Title, value, sent.Title, maxTitle)
	case "description":
		set(&a.Fields.Description, value, sent.Description, maxDescription)
	case "servings":
		if p.Servings == 0 {
			return false
		}
		setInt(&a.Fields.Servings, &p.Servings, &sent.Servings)
	case "prep":
		return setInt(&a.Fields.PrepMinutes, p.PrepMinutes, sent.PrepMinutes)
	case "cook":
		return setInt(&a.Fields.CookMinutes, p.CookMinutes, sent.CookMinutes)
	case "source":
		if p.SourceName != "" || value == "" { // a link alone keeps the stored name
			set(&a.Fields.SourceName, p.SourceName, recipe.Deref(sent.SourceName), maxSourceName)
		}
	case "tags":
		a.readTags(p.Tags, sent.Tags)
	}
	return true
}

// readTags diffs the answer's tags against sent, both split at commas and
// compared ignoring case: a stored tag with a part the answer dropped is
// deleted, an answer tag no kept stored tag holds is added, lower-cased
// as stored, so every view spells it as the recipe will. Adds past the
// tag limit count as unreadable; a delete frees no room, since the member
// may keep the tag. A stored comma tag that loses a part is deleted
// whole; its kept parts come back as tags of their own.
func (a *RefineAnswer) readTags(tags, sent []string) {
	answer := map[string]bool{}
	for _, t := range tags {
		answer[strings.ToLower(strings.TrimSpace(strings.TrimPrefix(t, "#")))] = true
	}
	kept, count := map[string]bool{}, len(sent)
	for _, s := range sent {
		var parts []string
		for p := range strings.SplitSeq(s, ",") {
			if p = strings.ToLower(strings.TrimSpace(p)); p != "" {
				parts = append(parts, p)
			}
		}
		if slices.ContainsFunc(parts, func(p string) bool { return !answer[p] }) {
			a.Tags = append(a.Tags, RefineTag{Op: "delete", Tag: s})
			continue
		}
		for _, p := range parts {
			kept[p] = true
		}
	}
	for _, t := range uniqueFold(slices.Clone(tags)) {
		t = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(t, "#")))
		switch {
		case t == "" || kept[t]:
		case count == maxTags || utf8.RuneCountInString(t) > maxTag:
			a.Unreadable++
		default:
			a.Tags = append(a.Tags, RefineTag{Op: "add", Tag: t})
			count++
		}
	}
}

// LanguageOf is the tag of the table that reads in's ingredient lines
// (detectLanguage), "" on a tie: a recipe no table recognizes is in a
// language the app may not have, never the member's by default. Headings
// are left out, so they decide no tie, and each line's id is cut.
// LanguageOf({2 EL Senf}) = "de"; LanguageOf({4 Eier}) = "".
func LanguageOf(in recipe.Input) string {
	structure := anyLanguage.patterns()
	var lines []string
	for l := range strings.SplitSeq(WriteText(recipe.Input{IngredientGroups: in.IngredientGroups}, ""), "\n") {
		if !structure.ingredientHeading.MatchString(l) && !structure.stepHeading.MatchString(l) {
			lines = append(lines, writtenID.ReplaceAllString(l, ""))
		}
	}
	return detectLanguage("", lines).tag
}

// ingredientsHeading says whether g is exactly a language's own
// ingredients heading ("Zutaten"), which a model sends as an add's group
// (refine 53): the line goes into the group of the line its id names,
// never into a new group. Exact, since "Zutaten für die Sauce" is a group.
func ingredientsHeading(g string) bool {
	for _, l := range languages {
		if strings.EqualFold(g, l.ingredientHeadings[0]) {
			return true
		}
	}
	return false
}
