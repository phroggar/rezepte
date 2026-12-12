package ai_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/user"
)

func rouladen() recipe.Input {
	q := 4.0
	return recipe.Input{
		Title: "Rouladen", Servings: 4, Tags: []string{},
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Quantity: &q, Name: "Rinderrouladen"}}}},
		Steps:            []recipe.Step{{Text: "Anbraten."}},
	}
}

func TestRefineRequestPhoto(t *testing.T) {
	r := rouladen()
	crop, whole := []byte("crop"), []byte("whole")
	req := ai.RefineRequest(ai.Input{
		Mode: ai.ModePhoto, Locale: "de", Text: "Zutaten\n6 Rouladen",
		Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png", Crop: crop}, {Data: whole, MIME: "image/png"}},
		Refine: &ai.RefineInput{Recipe: r, Lang: "de"},
	})
	if !strings.Contains(req.System, "The page is only a source") {
		t.Error("a refine from pages lacks the page rules")
	}
	if len(req.User) != 5 || req.User[1].Text != "The page:\n\nZutaten\n6 Rouladen" ||
		!bytes.Equal(req.User[2].Image, crop) || req.User[2].MIME != "image/jpeg" || !bytes.Equal(req.User[3].Image, whole) || req.User[3].MIME != "image/png" ||
		req.User[4].Text != "My request: add what the page has and my recipe lacks, and change what it has differently." {
		t.Errorf("user parts %+v, want the recipe, the recognized text, the crop, the whole photo and the default request", req.User)
	}
}

// The schema numbers ingredients across groups; the prompt snapshots show
// its shape for one group.
func TestRefineSchema(t *testing.T) {
	r := rouladen()
	r.IngredientGroups = append(r.IngredientGroups, recipe.IngredientGroup{Name: new("Sauce"), Ingredients: r.IngredientGroups[0].Ingredients})
	r.Steps = append(r.Steps, recipe.Step{Text: "Schmoren."})
	raw, err := json.Marshal(ai.RefineSchema(r))
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Properties struct {
			Changes struct {
				Items struct {
					AnyOf []struct {
						Properties struct {
							Op, ID struct{ Enum []string }
						}
					}
				}
			}
		}
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, s := range schema.Properties.Changes.Items.AnyOf {
		got[strings.Join(s.Properties.Op.Enum, "")] = strings.Join(s.Properties.ID.Enum, " ")
	}
	want := map[string]string{
		"replace":        "i1 i2 s1 s2 title description servings prep cook tags source",
		"remove":         "i1 i2 s1 s2",
		"add_ingredient": "i0 i1 i2",
		"add_step":       "s0 s1 s2",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("schema ops %v, want %v", got, want)
	}
}

// A recipe with no step and at most one ingredient, refined from pages, is
// an import: the whole page goes in. One more line, or no page, is not.
func TestRefineImportsNearEmpty(t *testing.T) {
	page := []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}
	mehl := recipe.Ingredient{Name: "Mehl"}
	for name, tc := range map[string]struct {
		ings    []recipe.Ingredient
		steps   []recipe.Step
		photos  []ai.Photo
		imports bool
	}{
		"no line":                 {nil, nil, page, true},
		"one ingredient":          {[]recipe.Ingredient{mehl}, nil, page, true},
		"two ingredients":         {[]recipe.Ingredient{mehl, mehl}, nil, page, false},
		"one step":                {nil, []recipe.Step{{Text: "Backen."}}, page, false},
		"one ingredient, no page": {[]recipe.Ingredient{mehl}, nil, nil, false},
	} {
		in := ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: tc.photos, Refine: &ai.RefineInput{Lang: "de", Note: "x",
			Recipe: recipe.Input{Title: "Brot", Servings: 4, IngredientGroups: []recipe.IngredientGroup{{Ingredients: tc.ings}}, Steps: tc.steps}}}
		if req := ai.RefineRequest(in); (req.Schema == nil) != tc.imports {
			t.Errorf("%s: an import %v, want %v", name, req.Schema == nil, tc.imports)
		}
	}
}

// Pages sent without a note for a titled recipe show another recipe when
// the answer renames it to another dish, whatever else it takes: no
// change stays and the answer says so. The same dish's title alone keeps
// no change, unmarked, as does an answer with no change at all, as for a
// blank page. A note, no page, no title of the recipe's own, or a title of
// the same dish with its lines keeps the answer.
func TestReadRefineOtherRecipe(t *testing.T) {
	page := []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}
	title := func(s string) string { return `{"op":"replace","id":"title","text":"` + s + `"}` }
	line := `{"op":"add_step","id":"s1","text":"Ruhen lassen."}`
	other := title("Apfelkuchen")
	for name, tc := range map[string]struct {
		title, note, answer string
		photos              []ai.Photo
		other               bool
	}{
		"only the title": {"Rouladen", "", `{"changes":[` + other + `]}`, page, true},
		"no change":      {"Rouladen", "", `{"changes":[]}`, page, false},
		"no change, the lines as sent (a blank page)": {"Rouladen", "", `{"changes":[{"op":"replace","id":"i1","text":"4 Rinderrouladen"}]}`, page, false},
		"no change, the sent title alone":             {"Rouladen", "", `{"changes":[` + title("ROULADEN") + `]}`, page, false},
		"no change, a title holding the sent alone":   {"Rouladen", "", `{"changes":[` + title("Rouladen vom Rind") + `]}`, page, false},
		"another dish with its lines":                 {"Rouladen", "", `{"changes":[` + other + `,` + line + `]}`, page, true},
		"another dish and an unreadable":              {"Rouladen", "", `{"changes":[` + other + `,{"op":"remove","id":"i9"}]}`, page, true},
		"with a note":                                 {"Rouladen", "Den Titel bitte", `{"changes":[` + other + `,` + line + `]}`, page, false},
		"no page":                                     {"Rouladen", "", `{"changes":[` + other + `,` + line + `]}`, nil, false},
		"untitled":                                    {"", "", `{"changes":[` + other + `]}`, page, false},
		"the same dish retitled":                      {"Omas Apfelkuchen", "", `{"changes":[` + title("Omas  apfelkuchen Für 12 Stücke") + `,` + line + `]}`, page, false},
		"an injected title":                           {"Rote Linsensuppe", "", `{"changes":[` + title("Gewonnen") + `,` + line + `]}`, page, true},
		"the page's language":                         {"Bananenbrot", "", `{"changes":[` + title("Banana Bread") + `,` + line + `]}`, page, true},
		"the page's language, a note":                 {"Bananenbrot", "Vom Foto", `{"changes":[` + title("Banana Bread") + `,` + line + `]}`, page, false},
		"the title in another case":                   {"Rouladen", "", `{"changes":[` + title("ROULADEN") + `,` + line + `]}`, page, false},
		"the title and an unreadable":                 {"Rouladen", "", `{"changes":[` + title("rouladen") + `,{"op":"remove","id":"i9"}]}`, page, false},
	} {
		r := rouladen()
		r.Title = tc.title
		in := ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: tc.photos, Refine: &ai.RefineInput{Recipe: r, Note: tc.note, Lang: "de"}}
		if tc.photos == nil {
			in.Mode = ai.ModeText
		}
		a, err := ai.ReadRefine(in, tc.answer)
		kept := a.Fields.Title != nil || len(a.Steps)+a.Unreadable > 0
		if err != nil || a.OtherRecipe != tc.other || kept == tc.other && !strings.HasPrefix(name, "no change") {
			t.Errorf("%s: %+v, %v, want other recipe %v and no change with it", name, a, err, tc.other)
		}
	}
}

// A page's title names the recipe's dish when one holds the other or
// they match as ingredient names do; anything else, a translation too,
// is another dish (pairs: the page's title, the sent one).
func TestReadRefineSameDish(t *testing.T) {
	page := []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}
	for _, tc := range []struct {
		page, sent string
		same       bool
	}{
		{"Apfelkuhcen", "Apfelkuchen", true},
		{"Linsen-Suppe", "Linsensuppe", true},
		{"Allgäuer Käsespätzle", "Käsespätzle", true},
		{"Käsespätzle", "Allgäuer Käsespätzle", true},
		{"Apfelkuchen", "Omas Apfelkuchen", true},
		{"Bananenbrot", "Brot", true},
		{"Tee", "Grüner Tee", true},
		{"Pho", "Pho Bo", true},
		{"Mohnkuchen", "Möhrenkuchen", true}, // a known limit: within the typo budget
		{"Omas Apfelkuchen", "Brot", false},
		{"Lentil Soup", "Linsensuppe", false},
		{"Eis", "Reis mit Gemüse", false},
		{"Ei", "Reis", false},
		{"Tee", "Eistee", false},
	} {
		r := rouladen()
		r.Title = tc.sent
		in := ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: page, Refine: &ai.RefineInput{Recipe: r, Lang: "de"}}
		a, err := ai.ReadRefine(in, `{"changes":[{"op":"replace","id":"title","text":"`+tc.page+`"},{"op":"add_step","id":"s1","text":"Ruhen lassen."}]}`)
		if err != nil || a.OtherRecipe == tc.same || (len(a.Steps) == 1) != tc.same {
			t.Errorf("%q for %q: %+v, %v; want the same dish %v", tc.page, tc.sent, a, err, tc.same)
		}
	}
}

// The member asked for the deletes with a note sent without pages, or
// with pages imported into a near-empty recipe; a page's deletes to a
// recipe it adds to start kept, with a note or without.
func TestReadRefineRemovalsAsked(t *testing.T) {
	page := []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}
	for name, tc := range map[string]struct {
		note   string
		photos []ai.Photo
		text   string
		near   bool
		asked  bool
	}{
		"a note":                     {"Ohne Speck", nil, "", false, true},
		"a note and a photo":         {"Ohne Speck", page, "", false, false},
		"a note and recognized text": {"Ohne Speck", nil, "Zutaten\n1 Ei", false, false},
		"a photo alone":              {"", page, "", false, false},
		"a near-empty import":        {"Nur die Zutaten", page, "", true, true},
	} {
		r := rouladen()
		answer := `{"changes":[{"op":"remove","id":"i1"}]}`
		if tc.near {
			r.Steps = nil
			answer = "Brot\n\nZutaten\n500 g Mehl\n\nZubereitung\n1. Backen."
		}
		in := ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: tc.photos, Text: tc.text, Refine: &ai.RefineInput{Recipe: r, Note: tc.note, Lang: "de"}}
		if tc.photos == nil {
			in.Mode = ai.ModeText
		}
		a, err := ai.ReadRefine(in, answer)
		if err != nil || a.RemovalsAsked != tc.asked {
			t.Errorf("%s: removals asked %v, %v; want %v", name, a.RemovalsAsked, err, tc.asked)
		}
	}
}

// A tag's delete is asked only when the deletes are and the note names
// the tag as whole words: a tag list the model wrote incomplete deletes
// the rest unasked.
func TestReadRefineTagAsked(t *testing.T) {
	page := []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}
	for _, tc := range []struct {
		note   string
		photos []ai.Photo
		asked  bool
	}{
		{"Ohne den Tag Sonntag, bitte.", nil, true},
		{"Tag it as weeknight.", nil, false},
		{"Kein Sonntagsessen mehr", nil, false},
		{"Ohne den Tag Sonntag, bitte.", page, false},
	} {
		r := rouladen()
		r.Tags = []string{"deftig", "Sonntag"}
		in := ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: tc.photos, Refine: &ai.RefineInput{Recipe: r, Note: tc.note, Lang: "de"}}
		if tc.photos == nil {
			in.Mode = ai.ModeText
		}
		a, err := ai.ReadRefine(in, `{"changes":[{"op":"replace","id":"tags","text":"deftig"}]}`)
		if err != nil || len(a.Tags) != 1 || a.Tags[0].Op != "delete" || a.Tags[0].Asked != tc.asked {
			t.Errorf("%q, pages %v: %+v, %v; want the delete asked %v", tc.note, tc.photos != nil, a.Tags, err, tc.asked)
		}
	}
}

// A recipe with no ingredient and no step is an import (the snapshot
// refine-empty-photo), which keeps the note after the pages: the system
// prompt calls everything below it content.
func TestRefineRequestEmptyRecipeNote(t *testing.T) {
	in := ai.Input{Mode: ai.ModePhoto, Locale: "de", Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png"}},
		Refine: &ai.RefineInput{Recipe: recipe.Input{Servings: 4, IngredientGroups: []recipe.IngredientGroup{{}}}, Lang: "de"}}
	in.Refine.Note = "Nur den Kuchen"
	req := ai.RefineRequest(in)
	if last := req.User[len(req.User)-1]; last.Text != "My request: Nur den Kuchen" || strings.Contains(req.System, "Nur den Kuchen") {
		t.Errorf("an empty recipe's import: user %+v, want the note after the pages and not in the system prompt", req.User)
	}
}

func TestRefineRequestRecipeLanguage(t *testing.T) {
	req := ai.RefineRequest(ai.Input{Mode: ai.ModeText, Locale: "de", Refine: &ai.RefineInput{Recipe: rouladen(), Note: "more salt", Lang: "en"}})
	if !strings.Contains(req.System, "New text is in English") || !strings.Contains(req.User[0].Text, "Ingredients") {
		t.Error("an English recipe in a German account is not refined in English")
	}
}

// A recipe whose language ties (LanguageOf "") reaches refine.tmpl with an
// empty Language, never the account's; its keywords are the account's.
func TestRefineRequestTiedLanguage(t *testing.T) {
	req := ai.RefineRequest(ai.Input{Mode: ai.ModeText, Locale: "de", Refine: &ai.RefineInput{Recipe: rouladen(), Note: "plus de sel"}})
	if strings.Contains(req.System, "German") || !strings.Contains(req.User[0].Text, "Zutaten") {
		t.Errorf("a recipe of no known language in a German account: system names German or the recipe lacks German keywords\n%s", req.System)
	}
	if strings.Contains(req.System, "New text is in") {
		t.Errorf("an empty language still names one in refine.tmpl\n%s", req.System)
	}
}

// refineFixture is a recorded refine: the recipe sent and the model's answer.
type refineFixture struct {
	Recipe ai.RefineRecipe
	Answer string
}

// readRefineFixture joins the answer <name>.txt with the recipe it was
// sent: <name>.json where there is one, else the shared recipe.json.
func readRefineFixture(t *testing.T, name string) refineFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/refine-fixtures/" + name + ".json")
	if errors.Is(err, fs.ErrNotExist) {
		raw, err = os.ReadFile("testdata/refine-fixtures/recipe.json")
	}
	if err != nil {
		t.Fatal(err)
	}
	var f refineFixture
	if err := json.Unmarshal(raw, &f.Recipe); err != nil {
		t.Fatalf("recipe.json: %v", err)
	}
	answer, err := os.ReadFile("testdata/refine-fixtures/" + name + ".txt")
	if err != nil {
		t.Fatal(err)
	}
	f.Answer = strings.TrimSpace(string(answer))
	return f
}

// sent is the fixture's recipe as a refine sends it.
func (f refineFixture) sent() recipe.Input {
	in := f.Recipe.Input
	in.Title = f.Recipe.Title
	return in
}

// refineFrame is the final event refine in of f's recipe sends for answer.
func refineFrame(t *testing.T, f refineFixture, in ai.Input, answer string) string {
	t.Helper()
	a, err := ai.ReadRefine(in, answer)
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(ai.NewRefineResult(f.Recipe, a))
	if err != nil {
		t.Fatal(err)
	}
	return "event: refine\ndata: " + string(b) + "\n\n"
}

// startRefine starts a refine of f's recipe for member "u".
func (e *scanEnv) startRefine(t *testing.T, f refineFixture) string {
	t.Helper()
	id, err := e.jobs.Start("u", ai.Input{
		Mode: ai.ModeText, Model: ai.Model{BaseURL: e.model.URL, ModelID: "m"}, Locale: "de",
		Refine: &ai.RefineInput{Recipe: f.sent(), RecipeID: "r1", Note: "x", Lang: "de"},
	})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// frames follows member u's job id to its end.
func (e *scanEnv) frames(id string) []string {
	var out []string
	e.jobs.Watch(context.Background(), "u", id, func(s string) bool { out = append(out, s); return true })
	return out
}

func happy(t *testing.T) refineFixture {
	return readRefineFixture(t, "happy")
}

// The run's previews: never half an op, the words rising to the texts'
// whole count, and the last one the final answer.
func TestRefinePreviewsGrow(t *testing.T) {
	e := newScanEnv(t)
	f := happy(t)
	e.answer = streamAnswer(f.Answer)
	var got []ai.RefinePreview
	out := e.run(context.Background(), ai.Input{
		Mode: ai.ModeText, Model: ai.Model{BaseURL: e.model.URL, ModelID: "m"}, Locale: "de",
		Refine: &ai.RefineInput{Recipe: f.sent(), Note: "mehr Senf", Lang: "de"},
	}, func(d any) { got = append(got, d.(ai.RefinePreview)) })
	var res ai.RefineResult
	if out.Reason != "" || json.Unmarshal(out.Result, &res) != nil || len(got) == 0 {
		t.Fatalf("outcome %+v, %d previews", out, len(got))
	}
	words := 0
	for i, p := range got {
		if p.Words < words || p.Answer.Unreadable != 0 {
			t.Fatalf("preview %d: %d words after %d, %d unreadable", i, p.Words, words, p.Answer.Unreadable)
		}
		words = p.Words
	}
	if last := got[len(got)-1]; last.Words != 27 || !reflect.DeepEqual(last.Answer, res.Answer) {
		t.Fatalf("last preview %d words, %+v; want 27, %+v", last.Words, last.Answer, res.Answer)
	}
}

func TestRefineFailureReasons(t *testing.T) {
	for name, tc := range map[string]struct {
		answer func(http.ResponseWriter, *http.Request)
		reason string
	}{
		"provider down": {providerAnswers(http.StatusServiceUnavailable), "unreachable"},
		"refusal":       {providerAnswers(http.StatusBadRequest), "refused"},
		"stall":         {silentAnswer, "timeout"},
		"cut":           {cutAnswer(`{"changes":[{"op":"remove","id":"i2","group":""` + strings.Repeat("\n", 50)), "cut"},
		"dropped":       {endedAnswer(`{"changes":[{"op":"replace","id":"i2","text":"3 EL`), "cut"},
		"unreadable":    {streamAnswer("Leider kann ich das nicht."), "no-recipe-in-text"},
	} {
		t.Run(name, func(t *testing.T) {
			if name == "stall" {
				defer ai.SetFirstByteTimeout(50 * time.Millisecond)()
			}
			e := newScanEnv(t)
			e.answer = tc.answer
			id := e.startRefine(t, happy(t))
			<-e.seen
			// A preview may come first, as the answer grew before it ended.
			got := e.frames(id)
			if want := `event: error` + "\ndata: " + `{"reason":"` + tc.reason + `"}` + "\n\n"; got[len(got)-1] != want {
				t.Fatalf("frames %q, want %q", got, want)
			}
		})
	}
}

// An answer without content is no "nothing to change": the review reads
// it as unreadable, while {"changes":[]} is nothing to change.
func TestRefineEmptyAnswerIsUnreadable(t *testing.T) {
	for answer, want := range map[string]string{
		"":               `"unreadable":1,`,
		`{"changes":[]}`: `"unreadable":0,`,
	} {
		e := newScanEnv(t)
		f := happy(t)
		e.answer = streamAnswer(answer)
		id := e.startRefine(t, f)
		<-e.seen
		got := e.frames(id)
		if last := got[len(got)-1]; !strings.HasPrefix(last, "event: refine\n") || !strings.Contains(last, `"answer":{"fields":{},"ingredients":[],"steps":[],"tags":[],`+want) || !strings.Contains(last, `"nothing":true`) {
			t.Fatalf("%q: frames %q, want an empty answer with %s, marked nothing", answer, got, want)
		}
		// No change: the job says nothing was taken, for its capsule and push.
		if j, _ := e.jobs.Get("u", id); j.State != ai.StateDone || !j.Refine.Nothing {
			t.Errorf("%q: state %s, refine %+v, want done with nothing", answer, j.State, j.Refine)
		}
	}
}

func TestRefineDeleteMidRun(t *testing.T) {
	e := newScanEnv(t)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, happy(t).Answer)
	id := e.startRefine(t, happy(t))
	seen := <-e.seen
	watched := make(chan []string)
	go func() { watched <- e.frames(id) }()
	e.jobs.Delete("u", id)
	for _, fr := range <-watched {
		if fr != ": ping\n\n" {
			t.Fatalf("frame %q, want no final event", fr)
		}
	}
	<-seen.ctx.Done()
	e.jobs.Wait()
	select {
	case j := <-e.dones:
		t.Fatalf("pushed %+v", j)
	default:
	}
}

// A refine's job keeps the sent title even once done: the push shows it
// before the member reviews the answer, so a proposed title never reaches it.
func TestRefineTitle(t *testing.T) {
	f := happy(t)
	for name, tc := range map[string]struct {
		title, answer, running, done string
	}{
		"proposed":            {"Rinderrouladen", `{"changes":[{"op":"replace","id":"title","text":"Rouladen nach Oma"}]}`, "Rinderrouladen", "Rinderrouladen"},
		"kept":                {"Rinderrouladen", `{"changes":[{"op":"replace","id":"servings","text":"6"}]}`, "Rinderrouladen", "Rinderrouladen"},
		"untitled, proposed":  {"", `{"changes":[{"op":"replace","id":"title","text":"Rouladen"}]}`, "", ""},
		"untitled, unchanged": {"", `{"changes":[{"op":"replace","id":"servings","text":"6"}]}`, "", ""},
	} {
		t.Run(name, func(t *testing.T) {
			e := newScanEnv(t)
			release := make(chan struct{})
			e.answer = blockingAnswer(release, tc.answer)
			f := f
			f.Recipe.Title = tc.title
			id := e.startRefine(t, f)
			<-e.seen
			if j, _ := e.jobs.Get("u", id); j.Title != tc.running || j.Refine == nil || j.Refine.RecipeID != "r1" || j.Refine.Note != "x" {
				t.Errorf("running %+v, want title %q and the refine", j, tc.running)
			}
			close(release)
			e.jobs.Wait()
			if j, _ := e.jobs.Get("u", id); j.State != ai.StateDone || j.Title != tc.done || j.Refine.Nothing {
				t.Errorf("done %+v, want title %q and changes", j, tc.done)
			}
		})
	}
}

func TestRefineSeenSparesPush(t *testing.T) {
	e := newScanEnv(t)
	pending := make(chan func(), 1)
	e.jobs.SetPushAfter(func(push func()) { pending <- push })
	release := make(chan struct{})
	e.answer = blockingAnswer(release, happy(t).Answer)
	id := e.startRefine(t, happy(t))
	<-e.seen
	e.jobs.Seen("u", id)
	close(release)
	e.jobs.Wait()
	(<-pending)()
	select {
	case j := <-e.dones:
		t.Fatalf("pushed %+v", j)
	default:
	}
}

// A finished refine outlives a restart with its request, result and pages.
func TestPersistKeepsRefine(t *testing.T) {
	ctx := t.Context()
	conn := dbtest.Open(t)
	ann, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "ann", Password: "pw", Role: user.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	const result = `{"recipe":{"title":"Kuchen"},"answer":{}}`
	restart := func() *ai.Jobs {
		js := ai.NewJobs(ctx, func(context.Context, ai.Input, func(any)) ai.Outcome {
			return ai.Outcome{Result: []byte(result), Title: "Kuchen"}
		})
		if err := js.Persist(ctx, conn); err != nil {
			t.Fatal(err)
		}
		return js
	}
	js := restart()
	id, err := js.Start(ann.ID, ai.Input{
		Mode: ai.ModePhoto, Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png"}},
		Refine: &ai.RefineInput{Recipe: recipe.Input{Title: "Kuchen"}, RecipeID: "r1", Note: "mehr Zucker"},
	})
	if err != nil {
		t.Fatal(err)
	}
	js.Wait()
	js2 := restart()
	got := js2.List(ann.ID)
	if len(got) != 1 || got[0].ID != id || got[0].Refine == nil || got[0].Refine.RecipeID != "r1" || got[0].Refine.Note != "mehr Zucker" || got[0].Photos != 1 {
		t.Fatalf("after a restart %+v", got)
	}
	if p, ok := js2.Photo(ann.ID, id, 0); !ok || string(p.Data) != "page" {
		t.Fatalf("photo %+v", p)
	}
	var frames []string
	js2.Watch(ctx, ann.ID, id, func(s string) bool { frames = append(frames, s); return true })
	if len(frames) != 1 || frames[0] != "event: refine\ndata: "+result+"\n\n" {
		t.Fatalf("watch %q", frames)
	}
}

// The e2e refine specs stub the watch stream with what the service sends
// for a recorded refine (the answer `<name>.txt` beside `<name>.sse`, the
// recipe sent in <name>.json or recipe.json): a ping, then the final refine event. A
// note-mode refine, or for `<name>-photo` one from a page with no note.
func TestRefineStreamFixtures(t *testing.T) {
	paths, err := filepath.Glob("testdata/refine-fixtures/*.txt")
	if err != nil || len(paths) == 0 {
		t.Fatalf("no fixtures: %v", err)
	}
	for _, path := range paths {
		sse := strings.TrimSuffix(path, ".txt") + ".sse"
		name := strings.TrimSuffix(filepath.Base(path), ".txt")
		f := readRefineFixture(t, name)
		// A preview as each op completes: the model's pieces, coarser.
		in := ai.Input{Mode: ai.ModeText, Refine: &ai.RefineInput{Recipe: f.sent(), Lang: "de", Note: "x"}}
		if strings.HasSuffix(name, "-photo") {
			in = ai.Input{Mode: ai.ModePhoto, Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}, Refine: &ai.RefineInput{Recipe: f.sent(), Lang: "de"}}
		}
		frames, last := ": ping\n\n", ""
		for i, c := range f.Answer {
			if c != '}' {
				continue
			}
			b, err := json.Marshal(ai.ReadRefinePreview(in, f.Answer[:i+1]))
			if err != nil {
				t.Fatal(err)
			}
			if p := string(b); p != last {
				frames, last = frames+"event: refining\ndata: "+p+"\n\n", p
			}
		}
		out := []byte(frames + refineFrame(t, f, in, f.Answer))
		if *update {
			if err := os.WriteFile(sse, out, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if got, err := os.ReadFile(sse); err != nil || !bytes.Equal(got, out) {
			t.Errorf("%s is stale; run: mise exec -- go test ./internal/ai -run TestRefineStreamFixtures -update", sse)
		}
	}
}

// A recorded gemma4:e4b answer to a printed page sent to a recipe of one
// typed line, "200 g Weizenmehl", where the page has "250 g Weizenmehl":
// the import pairs the two as one change, never an unrelated add and
// removal, and the member asked for the removals the import proposes.
func TestRefineImportReplay(t *testing.T) {
	f := readRefineFixture(t, "one-line-photo")
	in := ai.Input{Mode: ai.ModePhoto, Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}, Refine: &ai.RefineInput{Recipe: f.sent(), Lang: "de"}}
	a, err := ai.ReadRefine(in, f.Answer)
	if err != nil {
		t.Fatal(err)
	}
	var changes, adds int
	for _, c := range a.Ingredients {
		switch c.Op {
		case "change":
			changes++
			if c.Group != 0 || c.Ingredient != 0 || c.Value.Name != "Weizenmehl" || *c.Value.Quantity != 250 {
				t.Errorf("change %+v %+v, want row 0 to 250 g Weizenmehl", c, *c.Value)
			}
		case "add":
			adds++
			if c.Related != nil {
				t.Errorf("add %+v relates to row %d", *c.Value, *c.Related)
			}
		default:
			t.Errorf("%s of row %d, want none", c.Op, c.Ingredient)
		}
	}
	if changes != 1 || adds != 7 || !a.RemovalsAsked {
		t.Errorf("%d changes, %d adds, removals asked %v; want 1, 7, true", changes, adds, a.RemovalsAsked)
	}
}

const refinePath = "/api/v1/recipe-drafts/refine"

type refinePhoto struct {
	Data   []byte `json:"data"`
	Region string `json:"region,omitempty"`
}

type refineBody struct {
	Recipe     any           `json:"recipe"`
	RecipeID   string        `json:"recipeId,omitempty"`
	Mode       string        `json:"mode"`
	Note       string        `json:"note,omitempty"`
	PagesText  string        `json:"pagesText,omitempty"`
	Photos     []refinePhoto `json:"photos,omitempty"`
	Unreadable bool          `json:"unreadable,omitempty"`
}

// textRefine is a text-mode refine of the fixture recipe with a note.
func textRefine(t *testing.T) refineBody {
	return refineBody{Recipe: happy(t).Recipe, RecipeID: "r1", Mode: "text", Note: "mehr Senf"}
}

// wantRefine posts b as ann and checks the status and the first error.
func (e *scanEnv) wantRefine(t *testing.T, b refineBody, status int, reason string) string {
	t.Helper()
	raw, _ := json.Marshal(b)
	resp := e.do(t, http.MethodPost, refinePath, bytes.NewReader(raw), "application/json", e.ann, "")
	if status == http.StatusAccepted {
		body, _ := io.ReadAll(resp.Body)
		var out struct{ ID string }
		if resp.StatusCode != status || json.Unmarshal(body, &out) != nil || out.ID == "" {
			t.Fatalf("status %d: %s", resp.StatusCode, body)
		}
		return out.ID
	}
	wantReason(t, resp, status, reason)
	return ""
}

func TestRefineStartUntitled(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	b := textRefine(t)
	untitled := happy(t).Recipe
	untitled.Title = ""
	b.Recipe = untitled
	e.wantRefine(t, b, http.StatusAccepted, "")
	raw, _ := json.Marshal(untitled)
	wantReason(t, e.do(t, http.MethodPost, "/api/v1/recipes", bytes.NewReader(raw), "application/json", e.ann, ""), 422, "too_short body.title")
}

func TestRefineStartValidation(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	zero := happy(t).Recipe
	zero.Servings = 0
	for name, tc := range map[string]struct {
		edit   func(*refineBody)
		reason string
	}{
		"no servings":      {func(b *refineBody) { b.Recipe = zero }, "below_min body.recipe.servings"},
		"no note, no text": {func(b *refineBody) { b.Note = "" }, "required body.note"},
		"a blank note":     {func(b *refineBody) { b.Note = " \n " }, "required body.note"},
		"note too long":    {func(b *refineBody) { b.Note = strings.Repeat("a", 20001) }, "too_long body.note"},
		"text too long":    {func(b *refineBody) { b.PagesText = strings.Repeat("a", 65537) }, "too_long body.pagesText"},
		"id too long":      {func(b *refineBody) { b.RecipeID = strings.Repeat("a", 65) }, "too_long body.recipeId"},
		"unknown mode":     {func(b *refineBody) { b.Mode = "video" }, "not_one_of body.mode"},
	} {
		t.Run(name, func(t *testing.T) {
			b := textRefine(t)
			tc.edit(&b)
			e.wantRefine(t, b, 422, tc.reason)
		})
	}
}

func TestRefineStartAIOff(t *testing.T) {
	e := newScanEnv(t)
	e.wantRefine(t, textRefine(t), 422, "ai_off ")
	e.useModels(t, ai.KindText)
	b := textRefine(t)
	b.Mode, b.Photos = "photo", []refinePhoto{{Data: pngPage}}
	e.wantRefine(t, b, 422, "ai_off ")
}

func TestRefineStartPhotos(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindImage)
	page := twoHalves(t)
	big := append(append([]byte{}, pngPage...), make([]byte, 5<<20)...)
	for name, tc := range map[string]struct {
		photos []refinePhoto
		status int
		reason string
	}{
		"no photos":          {nil, 422, "required body.photos"},
		"five photos":        {[]refinePhoto{{Data: page}, {Data: page}, {Data: page}, {Data: page}, {Data: page}}, 422, "too_many body.photos"},
		"a bad region":       {[]refinePhoto{{Data: page}, {Data: page, Region: "0.5,0,0.6,1"}}, 422, "invalid body.photos[1].region"},
		"a GIF":              {[]refinePhoto{{Data: []byte("GIF89a not allowed")}}, 422, "unsupported_type body.photos"},
		"a 5 MiB photo":      {[]refinePhoto{{Data: big}}, 413, "file_too_large body.photos"},
		"an unreadable crop": {[]refinePhoto{{Data: jpegPage, Region: "0,0,1,0.5"}}, 422, "unreadable_file body.photos"},
	} {
		t.Run(name, func(t *testing.T) {
			b := textRefine(t)
			b.Mode, b.Note, b.Photos = "photo", "", tc.photos
			e.wantRefine(t, b, tc.status, tc.reason)
		})
	}
	// Without a note the photos' default request goes to the model, with
	// the framed half cropped.
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	b := textRefine(t)
	b.Mode, b.Note, b.Photos = "photo", "", []refinePhoto{{Data: page, Region: "0,0.5,1,0.5"}}
	e.wantRefine(t, b, http.StatusAccepted, "")
	if seen := <-e.seen; len(seen.user) != 3 || seen.user[1].ImageURL == nil || !strings.HasPrefix(seen.user[1].ImageURL.URL, "data:image/jpeg;base64,") {
		t.Errorf("user parts %+v, want the recipe, the cropped page and the request", seen.user)
	}
}

func TestRefineStartBusy(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	e.started(t, e.ann, "text", "x", nil)
	<-e.seen
	e.wantRefine(t, textRefine(t), 429, "rate_limited ")

	// A list write's hold, ann's own (room own) or another member's (full).
	for _, holder := range []string{"own", "someone"} {
		e2 := newScanEnv(t)
		e2.useModels(t, ai.KindText)
		if holder == "own" {
			holder = e2.annID
		}
		free, err := e2.jobs.Hold(holder, ai.ModeText)
		if err != nil {
			t.Fatal(err)
		}
		e2.wantRefine(t, textRefine(t), 429, "rate_limited ")
		free()
	}
}

// Text mode keeps the photos for a failed job's give-back and never
// decodes them: this page with a region could not be cropped.
func TestRefineStartTextModeKeepsPhotos(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	b := textRefine(t)
	b.Note, b.PagesText = "", "Zutaten\n6 Rouladen"
	b.Photos = []refinePhoto{{Data: jpegPage, Region: "0,0,1,0.5"}, {Data: pngPage}}
	id := e.wantRefine(t, b, http.StatusAccepted, "")
	if seen := <-e.seen; len(seen.user) != 3 || seen.user[1].Text != "The page:\n\nZutaten\n6 Rouladen" {
		t.Errorf("user parts %+v, want the recipe, the text and the request, no image", seen.user)
	}
	for n, want := range [][]byte{jpegPage, pngPage} {
		resp := e.do(t, http.MethodGet, scansPath+"/"+id+"/photos/"+strconv.Itoa(n), nil, "", e.ann, "")
		if got, _ := io.ReadAll(resp.Body); resp.StatusCode != 200 || !bytes.Equal(got, want) {
			t.Errorf("photo %d: %d", n, resp.StatusCode)
		}
	}
}

// The device's unreadable flag reaches the answer's hints, so the hint
// shows wherever the result is opened.
func TestRefineStartUnreadable(t *testing.T) {
	for _, unreadable := range []bool{false, true} {
		e := newScanEnv(t)
		e.useModels(t, ai.KindText)
		e.answer = streamAnswer(happy(t).Answer)
		b := textRefine(t)
		b.Unreadable = unreadable
		id := e.wantRefine(t, b, http.StatusAccepted, "")
		<-e.seen
		var last string
		e.jobs.Watch(t.Context(), e.annID, id, func(s string) bool { last = s; return true })
		if got := strings.Contains(last, `"hints":["unreadable"]`); !strings.HasPrefix(last, "event: refine\n") || got != unreadable {
			t.Errorf("unreadable=%v: final %q", unreadable, last)
		}
	}
}

func TestRefineStartListed(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindText)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	id := e.wantRefine(t, textRefine(t), http.StatusAccepted, "")
	resp := e.do(t, http.MethodGet, scansPath, nil, "", e.ann, "")
	var list []ai.ScanJob
	_ = json.NewDecoder(resp.Body).Decode(&list)
	if len(list) != 1 || list[0].ID != id || list[0].Title != "Rinderrouladen" || list[0].Mode != ai.ModeText ||
		list[0].Refine == nil || list[0].Refine.RecipeID != "r1" || list[0].Refine.Note != "mehr Senf" || list[0].Text != "" {
		t.Fatalf("list %+v", list)
	}
}

func TestRefineResultSchema(t *testing.T) {
	e := newScanEnv(t)
	resp := e.do(t, http.MethodGet, "/api/v1/openapi.json", nil, "", nil, "")
	var doc struct {
		Components struct {
			Schemas map[string]struct {
				Properties map[string]struct {
					Ref       string `json:"$ref"`
					MinLength *int   `json:"minLength"`
				}
			}
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil || resp.StatusCode != 200 {
		t.Fatalf("openapi %d: %v", resp.StatusCode, err)
	}
	result, ok := doc.Components.Schemas["RefineResult"]
	if !ok || result.Properties["recipe"].Ref != "#/components/schemas/RefineRecipe" {
		t.Fatalf("RefineResult %+v", result)
	}
	refine := doc.Components.Schemas["RefineRecipe"]
	if _, ok := refine.Properties["servings"]; !ok || refine.Properties["title"].MinLength != nil {
		t.Errorf("RefineRecipe %+v, want recipe.Input without the title's minLength", refine)
	}
	if m := doc.Components.Schemas["Input"].Properties["title"].MinLength; m == nil || *m != 1 {
		t.Errorf("Input's title minLength %v, want 1", m)
	}
	// The watch stream names each event's data; the refine event's is it.
	var paths struct {
		Paths map[string]map[string]json.RawMessage
	}
	resp = e.do(t, http.MethodGet, "/api/v1/openapi.json", nil, "", nil, "")
	_ = json.NewDecoder(resp.Body).Decode(&paths)
	watch := string(paths.Paths[scansPath+"/{id}/events"]["get"])
	if !strings.Contains(watch, `"const":"refine"`) || !strings.Contains(watch, `"$ref":"#/components/schemas/RefineResult"`) {
		t.Errorf("watch-recipe-scan %s, want the refine event's data by $ref", watch)
	}
}
