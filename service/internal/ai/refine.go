package ai

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// maxRefineBody holds four base64 pages and the recipe, note and text.
const maxRefineBody = maxPages*(maxScanPhoto*4/3+1024) + 1<<20

// RefineInput is what a refine reads besides the pages: the recipe as
// stored, its id, the member's request and the recipe's language tag,
// which the answer is written in whatever the member's own language. An
// empty Lang (recipeimport.LanguageOf on a tie) leaves the prompt's
// Language slot empty; units and keywords are then the member's.
type RefineInput struct {
	Recipe   recipe.Input
	RecipeID string
	Note     string
	Lang     string
}

// RefineRecipe is a recipe as a refine sends it: recipe.Input with only the
// title's non-empty rule lifted, so a new recipe without a title may ask
// for one. Its Title shadows Input.Title for huma and encoding/json alike.
type RefineRecipe struct {
	recipe.Input
	Title string `json:"title" maxLength:"200"`
}

// RefineResult is a finished refine's final event: the recipe as sent and
// the changes the answer reads as.
type RefineResult struct {
	Recipe  RefineRecipe              `json:"recipe" doc:"The recipe as sent; the answer's indices address it"`
	Answer  recipeimport.RefineAnswer `json:"answer"`
	Nothing bool                      `json:"nothing,omitempty" doc:"The final answer holds no change: nothing to take (another recipe, a blank page, nothing to change); absent on a preview"`
}

// NewRefineResult is the final event for answer a to recipe: Nothing says
// whether a holds any change.
func NewRefineResult(recipe RefineRecipe, a recipeimport.RefineAnswer) RefineResult {
	none := a.Fields == (recipeimport.RefineFields{}) && len(a.Ingredients)+len(a.Steps)+len(a.Tags) == 0
	return RefineResult{Recipe: recipe, Answer: a, Nothing: none}
}

// RefinePreview is a running refine's preview event: the result its
// complete ops read as so far, and how many words their texts hold, the
// op being written included.
type RefinePreview struct {
	RefineResult
	Words int `json:"words" doc:"The words of the answer's texts so far, the change being written included"`
}

// RefineJob is what a refine job carries besides a scan's fields.
type RefineJob struct {
	RecipeID string `json:"recipeId,omitempty" doc:"The saved recipe being refined, absent for a new one"`
	Note     string `json:"note" doc:"The member's instruction, empty for the default one"`
	Nothing  bool   `json:"nothing,omitempty" doc:"Done, and its answer holds no change: nothing to take (another recipe, a blank page, nothing to change)"`
}

// refineJob is the listed part of in's refine, nil for a scan.
func refineJob(in Input) *RefineJob {
	if in.Refine == nil {
		return nil
	}
	return &RefineJob{RecipeID: in.Refine.RecipeID, Note: in.Refine.Note}
}

// RefineRequest is the chat turn a refine sends; the eval measured each
// part on a small local model. The system prompt (refine.tmpl) asks for
// the changes as JSON ops keyed by line id, in the recipe's language,
// with the page rules only when pages are sent. The user turn is content
// and then the request: the recipe with ids (WriteText), the pages as
// ScanRequest sends them, and the member's request, the only instruction:
// the note, or without one the request to take what the photos add; for a
// recipe without a title it asks for one. Schema (RefineSchema) names
// only the recipe's ids. A near-empty recipe with pages (refineImports)
// is an import: the pages are read with the import's prompt, the note
// after them, and ReadImport reads the whole recipe it answers.
func RefineRequest(in Input) Request {
	r, pages := in.Refine, pageParts(in)
	lang := cmp.Or(r.Lang, in.Locale)
	req := execute(pieces, "refine_request", r.Note)
	if refineImports(in) {
		// The note goes after the pages, never into the system prompt
		// that calls everything below it content.
		system, user := Prompt(lang, FormatRecipe, SourcePages), pages
		if r.Note != "" {
			system += "\n\n" + execute(pieces, "refine_import", nil)
			user = append(slices.Clone(pages), Part{Text: req})
		}
		return Request{System: system, User: user, trace: traceOf(in)}
	}
	sl := slotsFor(lang, FormatRecipe, false)
	if r.Lang == "" {
		sl.Language = ""
	}
	system := execute(pieces, "refine", struct {
		slots
		Pages bool
	}{sl, len(pages) > 0})
	if r.Recipe.Title == "" {
		req += "\n" + execute(pieces, "refine_untitled", nil)
	}
	user := []Part{{Text: "My recipe:\n\n" + recipeimport.WriteText(r.Recipe, lang)}}
	for _, p := range pages {
		if p.Text != "" {
			p.Text = "The page:\n\n" + p.Text
		}
		user = append(user, p)
	}
	user = append(user, Part{Text: req})
	return Request{System: system, User: user, Schema: RefineSchema(r.Recipe), MaxTokens: answerTokens(user), trace: traceOf(in)}
}

// refineImports says whether in's refine is an import: pages to fill it
// from and a near-empty recipe, no step and at most one ingredient. A
// title or a line typed before reaching for the photo is nothing the
// page could be compared with, so the whole page is taken, and
// ReadImport proposes removing that line unless a page line names it
// alike.
func refineImports(in Input) bool {
	r := in.Refine
	n := 0
	for _, g := range r.Recipe.IngredientGroups {
		n += len(g.Ingredients)
	}
	return len(r.Recipe.Steps) == 0 && n <= 1 && len(pageParts(in)) > 0
}

// RefineSchema is the JSON schema of a refine answer to rec: {"changes":
// [op…]}, each op kind with its own shape, so a model never has to fill a
// field it sees no use for (it then runs away), and ids only the ones rec
// has: replace a line or a detail, remove a line, add an ingredient after
// i0…iN, add a step after s0…sN. Its properties are structs, never maps:
// a constrained model writes the fields in the schema's order, and it
// must choose the op before the id.
func RefineSchema(rec recipe.Input) any {
	type str struct {
		Type string   `json:"type"`
		Enum []string `json:"enum,omitempty"`
	}
	type props struct {
		Op    str  `json:"op"`
		ID    str  `json:"id"`
		Group *str `json:"group,omitempty"`
		Text  *str `json:"text,omitempty"`
	}
	type object struct {
		Type       string   `json:"type"`
		Extra      bool     `json:"additionalProperties"`
		Required   []string `json:"required"`
		Properties any      `json:"properties"`
	}
	ings, steps := []string{"i0"}, []string{"s0"}
	for _, g := range rec.IngredientGroups {
		for range g.Ingredients {
			ings = append(ings, "i"+strconv.Itoa(len(ings)))
		}
	}
	for i := range rec.Steps {
		steps = append(steps, "s"+strconv.Itoa(i+1))
	}
	lines := slices.Concat(ings[1:], steps[1:])
	text := &str{Type: "string"}
	shape := func(op string, ids []string, group, txt *str) object {
		required := []string{"op", "id"}
		if group != nil {
			required = append(required, "group")
		}
		if txt != nil {
			required = append(required, "text")
		}
		return object{"object", false, required, props{str{"string", []string{op}}, str{"string", ids}, group, txt}}
	}
	return object{"object", false, []string{"changes"}, map[string]any{"changes": map[string]any{"type": "array", "items": map[string]any{"anyOf": []object{
		shape("replace", slices.Concat(lines, recipeimport.RefineFieldIDs), nil, text),
		shape("remove", lines, nil, nil),
		shape("add_ingredient", ings, text, text),
		shape("add_step", steps, nil, text),
	}}}}}
}

// ReadRefine reads answer, the model's answer to RefineRequest(in):
// ReadImport for an import, ReadOps for the changes. An answer that takes
// another dish from the pages (otherRecipe) keeps no change and says
// OtherRecipe; one that gives the same dish nothing but its title keeps
// no change either, unmarked: the pages added nothing. The member asked
// for its deletes (RemovalsAsked) with a note sent without pages, or with
// pages sent to a near-empty recipe, whose typed line the page replaces;
// a page never asks to remove anything from a recipe it adds to, with a
// note or without. A tag's delete is asked (Asked) only when the note
// also names the tag: the model writes the whole tag list, and one it
// left a tag out of deletes that tag unasked.
func ReadRefine(in Input, answer string) (recipeimport.RefineAnswer, error) {
	var a recipeimport.RefineAnswer
	var err error
	imports := refineImports(in)
	if imports {
		a, err = recipeimport.ReadImport(answer, in.Refine.Recipe)
	} else {
		a, err = recipeimport.ReadOps(answer, in.Refine.Recipe)
		if other, lone := otherRecipe(in, a); err == nil && (other || lone) {
			a = recipeimport.RefineAnswer{Ingredients: []recipeimport.RefineIngredient{}, Steps: []recipeimport.RefineStep{}, Tags: []recipeimport.RefineTag{}, OtherRecipe: other}
		}
	}
	note := strings.TrimSpace(in.Refine.Note) != ""
	a.RemovalsAsked = err == nil && ((note && len(pageParts(in)) == 0) || imports)
	for i, t := range a.Tags {
		a.Tags[i].Asked = a.RemovalsAsked && t.Op == "delete" && recipeimport.HoldsName(in.Refine.Note, t.Tag)
	}
	return a, err
}

// otherRecipe reads a, the answer to pages sent with the default request
// for a recipe with a title: other when its new title names another dish,
// lone when it names the same dish and changes nothing else. An answer
// without a title is neither: a blank page answered by restating the sent
// lines is no other recipe. The member asked to fill the recipe, never to
// rename it, so a new title of another dish means the pages' dish
// replaced it (gemma4:e4b on a full recipe, the injected "Gewonnen" too).
// The same dish (sameDish) stays a proposal, unless it is all the answer
// gives: a small model answers a page with nothing the recipe lacks by its
// title alone. The code decides from the answer's shape, in any language,
// since a prompt rule or a schema field for it broke gemma4:e4b (AI hints,
// Rejected).
func otherRecipe(in Input, a recipeimport.RefineAnswer) (other, lone bool) {
	r := in.Refine
	f := a.Fields
	if r.Note != "" || r.Recipe.Title == "" || len(pageParts(in)) == 0 || f.Title == nil {
		return false, false
	}
	if !sameDish(*f.Title, r.Recipe.Title) {
		return true, false
	}
	f.Title = nil
	return false, f == (recipeimport.RefineFields{}) && len(a.Ingredients)+len(a.Steps)+len(a.Tags)+a.Unreadable == 0
}

// sameDish says whether titles a and b name one dish: one holds the
// other's words whole, case, accents and punctuation aside ("Omas
// Apfelkuchen Für 12 Stücke", "Apfelkuchen" for "Omas Apfelkuchen"), or
// they match as two ingredient names do (recipeimport.SameOrRelated: a
// typo, a hyphen, "Bananenbrot" for "Brot"). Anything else is another
// dish, a translation too ("Lentil Soup" for "Linsensuppe"): no language
// data.
func sameDish(a, b string) bool {
	return recipeimport.HoldsName(a, b) || recipeimport.HoldsName(b, a) || recipeimport.SameOrRelated(a, b)
}

// ReadRefinePreview reads answer, the answer to RefineRequest(in) so far,
// as ReadRefine reads the whole: only its complete ops (PartialOps), or
// for an import its complete lines with an open fence closed. What does
// not read yet is no change.
func ReadRefinePreview(in Input, answer string) RefinePreview {
	return refinePreviewer(in)(answer)
}

// refinePreviewer is ReadRefinePreview for one growing answer, reading it
// again only when its complete part changed since the last call.
func refinePreviewer(in Input) func(answer string) RefinePreview {
	r := in.Refine
	var p RefinePreview
	p.Recipe = RefineRecipe{Input: r.Recipe, Title: r.Recipe.Title}
	empty := recipeimport.RefineAnswer{Ingredients: []recipeimport.RefineIngredient{}, Steps: []recipeimport.RefineStep{}, Tags: []recipeimport.RefineTag{}}
	p.Answer = empty
	last := ""
	return func(answer string) RefinePreview {
		var complete string
		if refineImports(in) {
			complete, p.Words = answer[:strings.LastIndex(answer, "\n")+1], len(strings.Fields(answer))
			if recipeimport.OpenFence(complete) {
				complete += "```\n"
			}
		} else {
			complete, p.Words = recipeimport.PartialOps(answer)
		}
		if complete != last {
			last, p.Answer = complete, empty
			if a, err := ReadRefine(in, complete); err == nil {
				p.Answer = a
			}
		}
		return p
	}
}

// refine asks the model for in's changes and reads them against the sent
// recipe, previewing what the answer reads as so far whenever it grows.
// ponytail: scans the whole answer per piece for its complete ops,
// O(pieces²) bytes, and reads them only when they changed; an answer is at
// most maxAnswerTokens.
func refine(ctx context.Context, c *Client, in Input, preview func(any)) Outcome {
	r := in.Refine
	var text strings.Builder
	read := refinePreviewer(in)
	answer, err := c.Stream(ctx, in.Model, RefineRequest(in), func(d string) {
		text.WriteString(d)
		preview(read(text.String()))
	})
	if ctx.Err() != nil {
		return Outcome{} // deleted or shut down: nobody hears of it
	}
	// A cut answer never applies partly: it fails as "cut" (scanReason).
	// An empty body is no "nothing to change", which is {"changes":[]} or
	// an empty code block: the review says the answer could not be read.
	empty := errors.Is(err, ErrEmpty)
	if empty {
		answer, err = "", nil
	}
	var res RefineResult
	if err == nil {
		var a recipeimport.RefineAnswer
		a, err = ReadRefine(in, answer)
		if empty { // no answer at all says nothing about the pages
			a.Unreadable, a.OtherRecipe = 1, false
		}
		a.Hints = withUnreadable(a.Hints, in)
		res = NewRefineResult(RefineRecipe{Input: r.Recipe, Title: r.Recipe.Title}, a)
	}
	var out Outcome
	if err == nil {
		// The sent title, never the proposed one: a push shows it before
		// the member reviews the answer.
		out.Title = r.Recipe.Title
		out.Nothing = res.Nothing
		out.Result, err = json.Marshal(res)
	}
	if err != nil {
		out = Outcome{Reason: scanReason(err)}
		c.noteFailure(in.Model, out.Reason, err)
	}
	logEnd("ai: refine ended", err, "mode", in.Mode, "reason", out.Reason)
	return out
}

type refinePhoto struct {
	Data   []byte `json:"data" doc:"The page, base64; JPEG, PNG or WebP, at most 4 MiB"`
	Region string `json:"region,omitempty" doc:"x,y,w,h fractions, as start-recipe-scan's region"`
}

type refineIn struct {
	Body struct {
		Recipe     RefineRecipe  `json:"recipe"`
		RecipeID   string        `json:"recipeId,omitempty" maxLength:"64" doc:"The saved recipe being refined; routes the way back only, never trusted"`
		Mode       string        `json:"mode" enum:"text,photo"`
		Note       string        `json:"note,omitempty" maxLength:"20000" doc:"The member's instruction; required in text mode"`
		PagesText  string        `json:"pagesText,omitempty" maxLength:"65536" doc:"Browser-recognized text of the photos; content"`
		Unreadable bool          `json:"unreadable,omitempty" doc:"true says the browser's text recognition could not read part of the pages; the answer's hints then carry unreadable"`
		Photos     []refinePhoto `json:"photos,omitempty" maxItems:"4"`
	}
}

// RegisterRefine installs refine-recipe: session only, and the job is
// followed through the scan operations.
func RegisterRefine(api huma.API, jobs *Jobs, settings *SettingsService, images *image.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "refine-recipe", Method: http.MethodPost, Path: "/api/v1/recipe-drafts/refine",
		Summary: "Ask the AI for changes to a recipe in the background", Tags: []string{"recipes"},
		Description: "Starts a job that asks the owner's AI model for changes to the recipe sent, from the note in text mode, or from the photos, and answers its id at once. " +
			"The job is followed through the scan operations; its final event is `refine` with a `RefineResult` (components): the recipe as sent and the changes, whose indices address it. " +
			"The recipe is `create-recipe`'s body, except that the title may be empty. " +
			"422 says `ai_off` without an AI model for the mode (photo mode needs the image model), else the refused field; 429 means the model's limit of AI tasks at once is reached, by yours alone or by everyone's.",
		Security: auth.SessionSecurity, DefaultStatus: http.StatusAccepted,
		MaxBodyBytes: maxRefineBody, BodyReadTimeout: 60 * time.Second,
		Middlewares: huma.Middlewares{image.LimitBody(api, "body.photos", maxRefineBody)},
		Errors:      []int{401, 403, 413, 422, 429},
	}, func(ctx context.Context, in *refineIn) (*startScanOutput, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		b := &in.Body
		s, err := settings.Get(ctx)
		if err != nil {
			return nil, err
		}
		mode := Mode(b.Mode)
		m, ok := s.For(mode)
		if !ok {
			return nil, problem.Refuse(problem.AIOff, "no AI model is configured for this mode")
		}
		resolveLocal(m.BaseURL) // the job's model says local as its address does now
		note := strings.TrimSpace(b.Note)
		switch {
		case mode == ModePhoto && len(b.Photos) == 0:
			return nil, refused("body.photos", problem.Required, 0)
		case mode == ModeText && note == "" && strings.TrimSpace(b.PagesText) == "":
			return nil, refused("body.note", problem.Required, 0)
		}
		// No page is decoded or cropped for a refine that cannot run;
		// Start decides again under its lock.
		if jobs.Room(u.ID, mode) != RoomFree {
			return nil, errBusy()
		}
		photos := make([]Photo, len(b.Photos))
		for i, p := range b.Photos {
			if photos[i], err = readPage(ctx, images, p.Data, p.Region, mode, "body.photos", fmt.Sprintf("body.photos[%d].region", i)); err != nil {
				return nil, err
			}
		}
		rec := b.Recipe.Input
		rec.Title = b.Recipe.Title
		id, err := jobs.Start(u.ID, Input{
			Mode: mode, Model: m, Locale: string(u.Locale), Text: b.PagesText, Photos: photos, Unreadable: b.Unreadable,
			Refine: &RefineInput{Recipe: rec, RecipeID: b.RecipeID, Note: note, Lang: recipeimport.LanguageOf(rec)},
		})
		if errors.Is(err, ErrBusy) {
			return nil, errBusy()
		}
		if err != nil {
			return nil, err
		}
		return &startScanOutput{Body: ScanStarted{ID: id}}, nil
	})
}
