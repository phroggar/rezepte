package ai

import (
	"context"
	"embed"
	"io/fs"
	"net/http"
	"slices"
	"strings"
	"text/template"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/i18n"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

//go:embed messages/*.json
var messageFiles embed.FS

// The prompt's master texts, one per piece and in English for every
// language, and one example per language and format; see Prompt.
//
//go:embed prompts
var promptFiles embed.FS

// promptKeys are the catalog keys the service reads: the connection test's
// prompts. The prefix ai_test_ also matches UI copy, so the keys are listed.
var promptKeys = []string{"ai_test_joke_prompt", "ai_test_image_prompt"}

var catalogs = i18n.Catalogs(messageFiles)

// FilterCatalog keeps the prompt keys of a frontend catalog: the copy the
// service sends to the model.
func FilterCatalog(raw []byte) (map[string]string, error) {
	return i18n.Filter(raw, func(k string) bool { return slices.Contains(promptKeys, k) })
}

// text returns key in locale, falling back to English.
func text(locale, key string) string {
	s, _ := i18n.Lookup(catalogs, locale, key)
	return s
}

// Format is the shape the model answers in: the same text a member copies
// into an AI chat.
type Format int

// The formats: a recipe, or a shopping list.
const (
	FormatRecipe Format = iota
	FormatList
)

// Source is what the model reads below the prompt.
type Source int

// The sources.
const (
	SourcePages   Source = iota // photographed pages or their recognized text
	SourceOwnText               // the member's own text, typed or dictated
	SourceList                  // the member's text for a shopping list
)

var formatFiles = map[Format]string{FormatRecipe: "recipe", FormatList: "list"}

var sourceFiles = map[Source]string{SourcePages: "source_pages", SourceOwnText: "source_own", SourceList: "source_list"}

var funcs = template.FuncMap{"units": func(us []string) string { return strings.Join(us, ", ") }}

// pieces are prompts/*.tmpl: a format file defines <format>_chat,
// <format>_format and <format>_ask, a source or the app's rules is the
// file itself. examples are prompts/examples/<locale>.tmpl,
// each defining "recipe" and "list".
var pieces, examples = parsePrompts()

func parsePrompts() (*template.Template, map[string]*template.Template) {
	pieces := template.Must(template.New("").Funcs(funcs).ParseFS(promptFiles, "prompts/*.tmpl"))
	examples := map[string]*template.Template{}
	files, err := fs.Glob(promptFiles, "prompts/examples/*.tmpl")
	if err != nil {
		panic(err)
	}
	for _, f := range files {
		examples[strings.TrimSuffix(f[len("prompts/examples/"):], ".tmpl")] = template.Must(template.ParseFS(promptFiles, f))
	}
	return pieces, examples
}

// slots fill the master texts for one language, each from the place that
// owns it: the language's English name from i18n, the keywords and units
// from the import table, the example from prompts/examples.
type slots struct {
	recipeimport.PromptWords
	Language string
	Example  string
	Chat     bool // for the chat, which may write what the source lacks
	ForList  bool // for a shopping list, which has none of a recipe's parts
}

// slotsFor returns the slots for locale and format f, for the chat or for
// the app, English's for a locale without a name, an import table or an
// example.
func slotsFor(locale string, f Format, chat bool) slots {
	w, ok := recipeimport.PromptWordsFor(locale)
	ex := examples[locale]
	if !ok || ex == nil || i18n.EnglishName(locale) == "" {
		locale = i18n.BaseLocale()
		w, _ = recipeimport.PromptWordsFor(locale)
		ex = examples[locale]
	}
	s := slots{PromptWords: w, Language: i18n.EnglishName(locale), Chat: chat, ForList: f == FormatList}
	s.Example = execute(ex, formatFiles[f], s)
	return s
}

// execute runs the template name of t. The templates are embedded and
// TestPromptEveryLanguage runs each with every language, so an error can
// only come from a commit and fails that commit first.
func execute(t *template.Template, name string, data any) string {
	var b strings.Builder
	if err := t.ExecuteTemplate(&b, name, data); err != nil {
		panic("ai: prompt " + name + ": " + err.Error())
	}
	return strings.TrimSpace(b.String())
}

// Instruction is the text a member copies into an AI chat for format f,
// in locale: the chat's rules, the format and the opening question. Only
// the chat may estimate what it cannot read: there the member asks it to
// make a recipe up.
func Instruction(locale string, f Format) string {
	sl, name := slotsFor(locale, f, true), formatFiles[f]
	return execute(pieces, name+"_chat", sl) + "\n\n" + execute(pieces, name+"_format", sl) + "\n\n" + execute(pieces, name+"_ask", sl)
}

// Prompt is the system prompt when Rezepte itself asks the model: the
// format, the rules for the app asking, and how to read the source; never
// the chat's rules. The master texts are English for every language; the
// slots make the model write in the member's language with that
// language's keywords and units.
func Prompt(locale string, f Format, s Source) string {
	return prompt(locale, f, s, false)
}

// prompt is Prompt; keep leaves the language slot empty, so the model
// writes in the source's language instead of translating it (language.tmpl).
func prompt(locale string, f Format, s Source, keep bool) string {
	sl := slotsFor(locale, f, false)
	if keep {
		sl.Language = ""
	}
	return execute(pieces, formatFiles[f]+"_format", sl) + "\n\n" + execute(pieces, "app.tmpl", sl) + "\n\n" + execute(pieces, sourceFiles[s]+".tmpl", sl)
}

type instructionInput struct {
	Format string `path:"format" enum:"recipe,list"`
}

type instructionOutput struct {
	Body struct {
		Text string `json:"text" doc:"The instruction, in your language"`
	}
}

// RegisterInstructions installs the instruction a member copies into an
// AI chat. It needs no AI model: the chat is someone else's.
func RegisterInstructions(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-ai-instruction", Method: http.MethodGet, Path: "/api/v1/ai/instructions/{format}",
		Summary: "The instruction for an AI chat", Tags: []string{"recipes"},
		Description: "The text a member pastes into an AI chat so it answers with a recipe or a shopping list the import reads, in the member's language.",
		Security:    auth.SessionSecurity, Errors: []int{401, 403, 422},
	}, func(ctx context.Context, in *instructionInput) (*instructionOutput, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		out := &instructionOutput{}
		out.Body.Text = Instruction(string(u.Locale), map[string]Format{"recipe": FormatRecipe, "list": FormatList}[in.Format])
		return out, nil
	})
}
