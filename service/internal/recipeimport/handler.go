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
	Review        []DraftReview                     `json:"review" nullable:"false" doc:"Ingredients the parser was unsure about, by index into recipe.ingredientGroups"`
	SuggestedTags []string                          `json:"suggestedTags" nullable:"false" doc:"Keywords that are not tags in this collection yet"`
	Photo         recipe.OrNull[photoRef]           `json:"photo" doc:"Null when the page has no photo"`
	Duplicate     recipe.OrNull[recipe.SourceMatch] `json:"duplicate" doc:"A recipe already imported from this page; null when there is none"`
	Truncated     bool                              `json:"truncated" doc:"Something was cut to the recipe limits"`
	Cut           bool                              `json:"cut" doc:"The text broke off before its end, as an AI answer that stopped early does: check the last lines"`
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
	}
	if res.Draft.PhotoURL != "" {
		out.Photo = recipe.OrNull[photoRef]{V: &photoRef{Href: svc.PhotoHref(res.Draft.PhotoURL)}}
	}
	return out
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
			return nil, huma.Error422UnprocessableEntity("import failed", problem.At(loc, problem.NoRecipe, err.Error()))
		case errors.Is(err, ErrNoRecipeInText):
			return nil, huma.Error422UnprocessableEntity("import failed", problem.At(loc, problem.NoRecipeInText, err.Error()))
		case err != nil:
			return nil, err
		}
		out := &draftOutput{Body: DraftBody(res, svc)}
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
			w.Header().Set("X-Content-Type-Options", "nosniff")
			_, _ = w.Write(body)
		}}, nil
	})
}
