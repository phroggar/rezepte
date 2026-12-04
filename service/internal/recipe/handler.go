package recipe

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
)

type listInput struct {
	Query         string   `query:"q" maxLength:"100" doc:"Full-text search: every word must occur in the title, description, ingredients or tags, also inside a longer word from 3 characters on"`
	Tags          []string `query:"tags" doc:"Restrict to recipes carrying all of these tags"`
	Ingredients   []string `query:"ingredients,explode" maxLength:"120" doc:"Ingredient chips, one parameter each (a name may hold a comma), the first 20 counting: only recipes using at least one, best match first, with a pantry on the page"`
	Have          []string `query:"have,explode" maxLength:"120" doc:"Ingredients the caller has, one parameter each, the first 100 counting: they lower a recipe's missing count, not its chips; needs ingredients"`
	MaxMinutes    int      `query:"maxMinutes" minimum:"0" maximum:"1440" doc:"Only recipes whose total time is at most this many minutes"`
	FavoritesOnly bool     `query:"favorites" doc:"Restrict to the caller's own favorites"`
	Author        string   `query:"author" maxLength:"64" doc:"Restrict to recipes written by this username"`
	Sort          string   `query:"sort" enum:"updated,created,title,tasty" default:"updated" doc:"Result order: tasty puts the most tasty marks first; updated, with a q, puts the best matches first"`
	Page          int      `query:"page" minimum:"1" default:"1" doc:"1-based page number"`
	Limit         int      `query:"limit" minimum:"1" maximum:"100" default:"24" doc:"Page size"`
}

type listOutput struct {
	Body Page
}

type getRecipeInput struct {
	ID string `path:"id"`
}

type getRecipeBySlugInput struct {
	Slug string `path:"slug"`
}

type recipeOutput struct {
	Body Recipe
}

type createRecipeInput struct {
	Body Input
}

type updateRecipeInput struct {
	ID   string `path:"id"`
	Body Input
}

type deleteRecipeInput struct {
	ID string `path:"id"`
}

type deleteRecipeOutput struct{}

// favoriteInput and favoriteOutput also serve the tasty pair, which takes
// the same path parameter and answers with the same empty body.
type favoriteInput struct {
	ID string `path:"id"`
}

type favoriteOutput struct{}

// TagList is the response body of the list-tags operation.
type TagList struct {
	Items []TagCount `json:"items" nullable:"false"`
}

// tagListInput narrows the counts the way listInput narrows the list. The
// overview leaves out q for its search suggestions, since the text there is
// typed to find a tag and picking one clears it, and passes it for the
// desktop row of tags, where a pick keeps the text.
type tagListInput struct {
	Query         string   `query:"q" maxLength:"100" doc:"Count only recipes matching this full-text search"`
	Tags          []string `query:"tags" doc:"Count only recipes carrying all of these tags"`
	MaxMinutes    int      `query:"maxMinutes" minimum:"0" maximum:"1440" doc:"Count only recipes whose total time is at most this many minutes"`
	FavoritesOnly bool     `query:"favorites" doc:"Count only the caller's own favorites"`
	Author        string   `query:"author" maxLength:"64" doc:"Count only recipes written by this username"`
}

type tagListOutput struct {
	Body TagList
}

// IngredientList is the response body of the list-ingredients operation.
type IngredientList struct {
	Items []IngredientSuggestion `json:"items" nullable:"false"`
}

type ingredientListInput struct {
	Query string `query:"q" maxLength:"100" doc:"Offer the ingredient names with a word starting with this text"`
	Limit int    `query:"limit" minimum:"1" maximum:"50" default:"10" doc:"Most suggestions to return"`
}

type ingredientListOutput struct {
	Body IngredientList
}

// AuthorList is the response body of the list-authors operation.
type AuthorList struct {
	Items []AuthorCount `json:"items" nullable:"false"`
}

type authorListOutput struct {
	Body AuthorList
}

// Register installs the recipe and tag operations onto api: listing
// (with search and tag filtering), lookup by id or slug, create, update,
// delete, and the tag list with usage counts. Every operation requires a
// session or a scoped API token (Security: auth.Protected(...)); the caller
// is responsible for installing the matching auth.Middleware via
// httpserver.Options.APIMiddleware before Register runs.
func Register(api huma.API, svc *Service) {
	huma.Register(api, huma.Operation{
		OperationID: "list-recipes",
		Method:      http.MethodGet,
		Path:        "/api/v1/recipes",
		Summary:     "List and search recipes",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
	}, func(ctx context.Context, in *listInput) (*listOutput, error) {
		// UserID is filled from the context on every request, not only when
		// a favorites filter is set - otherwise Card.Favorite would be
		// wrong on every card for every caller. An unauthenticated context
		// (not possible here, since this operation requires a session, but
		// defended anyway) leaves it "", which disables the favorite
		// lookup rather than matching rows - see ListParams.UserID.
		u, _ := auth.UserFrom(ctx)
		page, err := svc.List(ctx, ListParams{
			Query:         in.Query,
			Tags:          in.Tags,
			Ingredients:   in.Ingredients,
			Have:          in.Have,
			MaxMinutes:    in.MaxMinutes,
			FavoritesOnly: in.FavoritesOnly,
			Author:        in.Author,
			Sort:          in.Sort,
			Page:          in.Page,
			Limit:         in.Limit,
			UserID:        u.ID,
		})
		if err != nil {
			return nil, err
		}
		return &listOutput{Body: page}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-recipe",
		Method:      http.MethodGet,
		Path:        "/api/v1/recipes/{id}",
		Summary:     "Get a recipe by id",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
		Errors:      []int{404},
	}, func(ctx context.Context, in *getRecipeInput) (*recipeOutput, error) {
		r, err := svc.ByID(ctx, in.ID)
		if errors.Is(err, ErrNotFound) {
			return nil, huma.Error404NotFound("recipe not found")
		}
		if err != nil {
			return nil, err
		}
		if err := fillCaller(ctx, svc, &r); err != nil {
			return nil, err
		}
		return &recipeOutput{Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-recipe-by-slug",
		Method:      http.MethodGet,
		Path:        "/api/v1/recipes/by-slug/{slug}",
		Summary:     "Get a recipe by slug",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
		Errors:      []int{404},
	}, func(ctx context.Context, in *getRecipeBySlugInput) (*recipeOutput, error) {
		r, err := svc.BySlug(ctx, in.Slug)
		if errors.Is(err, ErrNotFound) {
			return nil, huma.Error404NotFound("recipe not found")
		}
		if err != nil {
			return nil, err
		}
		if err := fillCaller(ctx, svc, &r); err != nil {
			return nil, err
		}
		return &recipeOutput{Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "create-recipe",
		Method:        http.MethodPost,
		Path:          "/api/v1/recipes",
		Summary:       "Create a recipe",
		Tags:          []string{"recipes"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusCreated,
		Errors:        []int{422},
	}, func(ctx context.Context, in *createRecipeInput) (*recipeOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		r, err := svc.CreateAnnounced(ctx, u.ID, in.Body)
		if herr := inputError(err); herr != nil {
			return nil, herr
		}
		if err != nil {
			return nil, err
		}
		if err := fillCaller(ctx, svc, &r); err != nil {
			return nil, err
		}
		return &recipeOutput{Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-recipe",
		Method:      http.MethodPut,
		Path:        "/api/v1/recipes/{id}",
		Summary:     "Update a recipe",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesWrite),
		Errors:      []int{403, 404, 422},
	}, func(ctx context.Context, in *updateRecipeInput) (*recipeOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		r, err := svc.Update(ctx, in.ID, u, in.Body)
		if errors.Is(err, ErrNotFound) {
			return nil, huma.Error404NotFound("recipe not found")
		}
		if herr := accessError(err); herr != nil {
			return nil, herr
		}
		if herr := inputError(err); herr != nil {
			return nil, herr
		}
		if err != nil {
			return nil, err
		}
		if err := fillCaller(ctx, svc, &r); err != nil {
			return nil, err
		}
		return &recipeOutput{Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-recipe",
		Method:        http.MethodDelete,
		Path:          "/api/v1/recipes/{id}",
		Summary:       "Delete a recipe",
		Tags:          []string{"recipes"},
		Security:      auth.Protected(auth.ScopeRecipesDelete),
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{403, 404},
	}, func(ctx context.Context, in *deleteRecipeInput) (*deleteRecipeOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.Delete(ctx, in.ID, u); err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, huma.Error404NotFound("recipe not found")
			}
			if herr := accessError(err); herr != nil {
				return nil, herr
			}
			return nil, err
		}
		return &deleteRecipeOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "set-favorite",
		Method:        http.MethodPut,
		Path:          "/api/v1/recipes/{id}/favorite",
		Summary:       "Mark a recipe as a favorite",
		Tags:          []string{"recipes"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{404},
	}, func(ctx context.Context, in *favoriteInput) (*favoriteOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.SetFavorite(ctx, u.ID, in.ID, true); err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, huma.Error404NotFound("recipe not found")
			}
			return nil, err
		}
		return &favoriteOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-favorite",
		Method:        http.MethodDelete,
		Path:          "/api/v1/recipes/{id}/favorite",
		Summary:       "Clear a recipe's favorite mark",
		Tags:          []string{"recipes"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *favoriteInput) (*favoriteOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.SetFavorite(ctx, u.ID, in.ID, false); err != nil {
			return nil, err
		}
		return &favoriteOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "set-tasty",
		Method:        http.MethodPut,
		Path:          "/api/v1/recipes/{id}/tasty",
		Summary:       "Mark somebody else's recipe as tasty",
		Description:   "Everyone sees how many members marked a recipe tasty and who. The author cannot mark their own recipe: 403.",
		Tags:          []string{"recipes"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{403, 404},
	}, func(ctx context.Context, in *favoriteInput) (*favoriteOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.SetTasty(ctx, u.ID, in.ID, true); err != nil {
			switch {
			case errors.Is(err, ErrNotFound):
				return nil, huma.Error404NotFound("recipe not found")
			case errors.Is(err, ErrOwnRecipe):
				return nil, problem.Coded(http.StatusForbidden, problem.OwnRecipe, err.Error())
			}
			return nil, err
		}
		return &favoriteOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-tasty",
		Method:        http.MethodDelete,
		Path:          "/api/v1/recipes/{id}/tasty",
		Summary:       "Clear a recipe's tasty mark",
		Tags:          []string{"recipes"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *favoriteInput) (*favoriteOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.SetTasty(ctx, u.ID, in.ID, false); err != nil {
			return nil, err
		}
		return &favoriteOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-tags",
		Method:      http.MethodGet,
		Path:        "/api/v1/tags",
		Summary:     "List tags with usage counts",
		Description: "Without filters, every tag in use. With them, only the tags the matching recipes carry, counted among those recipes.",
		Tags:        []string{"tags"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
	}, func(ctx context.Context, in *tagListInput) (*tagListOutput, error) {
		u, _ := auth.UserFrom(ctx)
		tags, err := svc.TagsFor(ctx, ListParams{
			Query:         in.Query,
			Tags:          in.Tags,
			MaxMinutes:    in.MaxMinutes,
			FavoritesOnly: in.FavoritesOnly,
			Author:        in.Author,
			UserID:        u.ID,
		})
		if err != nil {
			return nil, err
		}
		if tags == nil {
			tags = []TagCount{}
		}
		return &tagListOutput{Body: TagList{Items: tags}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-ingredients",
		Method:      http.MethodGet,
		Path:        "/api/v1/ingredients",
		Summary:     "Suggest ingredients for the ingredient search",
		Description: "The ingredient names with a word starting with q, best first, each with how many recipes use it and the other names it covers.",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
	}, func(ctx context.Context, in *ingredientListInput) (*ingredientListOutput, error) {
		items, err := svc.IngredientSuggestions(ctx, in.Query, in.Limit)
		if err != nil {
			return nil, err
		}
		return &ingredientListOutput{Body: IngredientList{Items: items}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-authors",
		Method:      http.MethodGet,
		Path:        "/api/v1/authors",
		Summary:     "List the people who wrote recipes, with counts",
		Tags:        []string{"recipes"},
		Security:    auth.Protected(auth.ScopeRecipesRead),
	}, func(ctx context.Context, _ *struct{}) (*authorListOutput, error) {
		// A facet, not a list of people: it names who wrote recipes and how
		// many, under the recipes:read scope the overview already holds.
		// Who has an account at all, and in which role, is /api/v1/people.
		authors, err := svc.Authors(ctx)
		if err != nil {
			return nil, err
		}
		if authors == nil {
			authors = []AuthorCount{}
		}
		return &authorListOutput{Body: AuthorList{Items: authors}}, nil
	})

	registerComments(api, svc)
}

// fillCaller runs FillCaller for the caller, derived strictly from ctx
// (auth.UserFrom), never from r or any path/query/body value - a caller must
// not be able to name whose favorites are being read. A token caller carries
// its creator as that user. A context without a user (defended against even
// though every operation calling it requires a session or a token) leaves
// the caller-dependent fields unset.
func fillCaller(ctx context.Context, svc *Service, r *Recipe) error {
	u, ok := auth.UserFrom(ctx)
	if !ok {
		return nil
	}
	return svc.FillCaller(ctx, u, r)
}

// accessError maps the two permission errors to 403; nil for anything else.
func accessError(err error) error {
	switch {
	case errors.Is(err, ErrEditForbidden), errors.Is(err, ErrDeleteForbidden):
		return problem.Coded(http.StatusForbidden, problem.Locked, err.Error())
	}
	return nil
}

// inputError turns a RefError or BlankError into the 422 that names the
// exact JSON path; any other error gives nil.
func inputError(err error) error {
	var refErr *RefError
	if errors.As(err, &refErr) {
		return huma.Error422UnprocessableEntity("validation failed", problem.At(refErr.Location(), problem.StaleLink, refErr.Msg))
	}
	var blank *BlankError
	if errors.As(err, &blank) {
		return huma.Error422UnprocessableEntity("validation failed", problem.At(blank.Where, problem.Blank, blank.Error()))
	}
	return nil
}
