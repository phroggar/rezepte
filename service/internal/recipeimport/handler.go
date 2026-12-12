package recipeimport

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
)

type draftInput struct {
	Body struct {
		URL  string `json:"url,omitempty" required:"false" maxLength:"2000" pattern:"^https?://" doc:"Address of a recipe page; give this or text"`
		Text string `json:"text,omitempty" required:"false" maxLength:"65536" doc:"A recipe copied as plain text; give this or url"`
	}
}

type photoRef struct {
	Href string `json:"href" doc:"Fetch within two minutes; answers the photo or 404"`
}

// DraftAnswer is a draft as the API answers it, from the text import and
// from a scan alike.
type DraftAnswer struct {
	Recipe        recipe.Input                      `json:"recipe" doc:"Valid for POST /api/v1/recipes once a title is set"`
	Review        []DraftReview                     `json:"review" nullable:"false" doc:"Ingredients the parser was unsure about, or whose AI-written line holds a number the text sent did not, by index into recipe.ingredientGroups"`
	SuggestedTags []string                          `json:"suggestedTags" nullable:"false" doc:"Keywords that are not tags in this collection yet"`
	Photo         recipe.OrNull[photoRef]           `json:"photo" doc:"Null when the page has no photo"`
	Duplicate     recipe.OrNull[recipe.SourceMatch] `json:"duplicate" doc:"A recipe already imported from this page; null when there is none"`
	Truncated     bool                              `json:"truncated" doc:"Something was cut to the recipe limits"`
	Cut           bool                              `json:"cut" doc:"The text broke off before its end, as an AI answer that stopped early does: check the last lines"`
	Hints         []string                          `json:"hints,omitempty" nullable:"false" enum:"unreadable,estimated" doc:"What an AI answer noticed about itself (a hint line), absent when nothing. unreadable: parts could not be read; estimated: amounts were converted or estimated, or the description, a group name, a step, a time or the servings holds a number the text sent did not"`
}

type draftOutput struct {
	Body DraftAnswer
}

// DraftBody is res as the API answers it.
func DraftBody(res Result, svc *Service) DraftAnswer {
	out := DraftAnswer{
		Recipe:        res.Draft.Recipe,
		Review:        append([]DraftReview{}, res.Draft.Review...),
		SuggestedTags: append([]string{}, res.Draft.SuggestedTags...),
		Duplicate:     recipe.OrNull[recipe.SourceMatch]{V: res.Duplicate},
		Truncated:     res.Draft.Truncated,
		Cut:           res.Draft.Cut,
		Hints:         res.Draft.Hints,
	}
	if res.Draft.PhotoURL != "" {
		out.Photo = recipe.OrNull[photoRef]{V: &photoRef{Href: svc.PhotoHref(res.Draft.PhotoURL)}}
	}
	return out
}

type checkInput struct {
	Body struct {
		Text string `json:"text" maxLength:"65536" doc:"Pasted text, as create-recipe-draft takes it"`
	}
}

type checkOutput struct {
	Body struct {
		Structured bool `json:"structured" doc:"The text is laid out as a recipe already: an ingredients heading, and a method heading or numbered steps. False for free text, which an AI can turn into a recipe; create-recipe-draft may still take it"`
	}
}

type photoInput struct {
	Src   string `query:"src" required:"true"`
	Token string `query:"token" required:"true"`
}

// Register adds the draft operations. Call after recipe.Register.
func Register(api huma.API, svc *Service) {
	huma.Register(api, huma.Operation{
		OperationID: "create-recipe-draft",
		Method:      http.MethodPost,
		Path:        "/api/v1/recipe-drafts",
		Summary:     "Read a recipe page or pasted text into an unsaved draft",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesWrite),
		Errors:      []int{401, 403, 422},
	}, func(ctx context.Context, in *draftInput) (*draftOutput, error) {
		hasURL, hasText := in.Body.URL != "", in.Body.Text != ""
		if hasURL == hasText {
			return nil, huma.Error422UnprocessableEntity("validation failed",
				problem.At("body", problem.NeedsExactlyOne, "give exactly one of url and text"))
		}
		var res Result
		var err error
		loc := "body.text"
		if hasURL {
			loc = "body.url"
			res, err = svc.FromURL(ctx, in.Body.URL)
		} else {
			res, err = svc.FromText(ctx, in.Body.Text)
		}
		switch {
		case errors.Is(err, ErrUnreachable):
			slog.InfoContext(ctx, "recipe import: fetch failed", "err", err)
			return nil, huma.Error422UnprocessableEntity("import failed", problem.At(loc, problem.Unreachable, ErrUnreachable.Error()))
		case errors.Is(err, ErrNoRecipe):
			detail := problem.At(loc, problem.NoRecipe, err.Error())
			if nr, ok := errors.AsType[*NoRecipeError](err); ok {
				detail.PageText = nr.PageText
			}
			return nil, huma.Error422UnprocessableEntity("import failed", detail)
		case errors.Is(err, ErrNoRecipeInText):
			return nil, huma.Error422UnprocessableEntity("import failed", problem.At(loc, problem.NoRecipeInText, err.Error()))
		case err != nil:
			return nil, err
		}
		out := &draftOutput{Body: DraftBody(res, svc)}
		return out, nil
	})

	// The text's shape from the import's own reading, without building a
	// draft or touching the database, so the import dialog can ask while
	// the member types and offer the AI for text not laid out as a recipe.
	huma.Register(api, huma.Operation{
		OperationID: "check-recipe-text",
		Method:      http.MethodPost,
		Path:        "/api/v1/recipe-drafts/check",
		Summary:     "Tell whether pasted text is laid out as a recipe",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesWrite),
		Errors:      []int{401, 403, 422},
	}, func(_ context.Context, in *checkInput) (*checkOutput, error) {
		out := &checkOutput{}
		_, out.Body.Structured = ReadShape(in.Body.Text)
		return out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "get-recipe-draft-photo",
		Method:      http.MethodGet,
		Path:        "/api/v1/recipe-drafts/photo",
		Summary:     "The photo a draft found, while its token lasts",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesWrite),
		Errors:      []int{401, 403, 404},
		Responses: map[string]*huma.Response{"200": {
			Description: "The photo as the source served it",
			Content: map[string]*huma.MediaType{
				"image/jpeg": {Schema: &huma.Schema{Type: "string", Format: "binary"}},
				"image/png":  {Schema: &huma.Schema{Type: "string", Format: "binary"}},
				"image/webp": {Schema: &huma.Schema{Type: "string", Format: "binary"}},
			},
		}},
	}, func(ctx context.Context, in *photoInput) (*huma.StreamResponse, error) {
		body, ct, err := svc.Photo(ctx, in.Src, in.Token)
		if err != nil {
			slog.InfoContext(ctx, "recipe import: photo refused", "err", err)
			return nil, huma.Error404NotFound("not found")
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			_, w := humago.Unwrap(hctx)
			w.Header().Set("Content-Type", ct)
			w.Header().Set("Cache-Control", "no-store")
			_, _ = w.Write(body)
		}}, nil
	})
}
