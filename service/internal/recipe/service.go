package recipe

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"uuid"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/user"
)

// Service creates, updates, deletes and loads recipes, keeping slugs, tags
// and the full-text search index consistent with the stored documents.
type Service struct {
	conn     *sql.DB
	q        *sqlc.Queries
	now      func() time.Time
	imageDir string // "" disables image directory cleanup on Delete
	notifier CommentNotifier
	tasty    TastyNotifier
}

// NewService returns a Service backed by conn. imageDir tells Delete where
// recipe image directories live (<dir>/<recipeId>) so it can remove them
// after the recipe row is gone; "" disables that cleanup.
func NewService(conn *sql.DB, imageDir string) *Service {
	return &Service{conn: conn, q: sqlc.New(conn), now: time.Now, imageDir: imageDir}
}

// CommentNotifier hears of every comment added, after it was committed.
type CommentNotifier interface {
	CommentAdded(ctx context.Context, recipeID string, commentID int64)
}

// SetCommentNotifier hands every added comment to n; nil (the default) is off.
func (s *Service) SetCommentNotifier(n CommentNotifier) { s.notifier = n }

// TastyNotifier hears of every new tasty mark, after it was stored; not of
// a mark that existed already, nor of one cleared.
type TastyNotifier interface {
	TastyMarked(ctx context.Context, userID, recipeID string)
}

// SetTastyNotifier hands every new tasty mark to n; nil (the default) is off.
func (s *Service) SetTastyNotifier(n TastyNotifier) { s.tasty = n }

// SetClock overrides the time source. Intended for tests and the demo seed.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// Create stores a new recipe as createdBy, assigning it a slug derived from
// the title (numbered on collision), and indexes it for search. It announces
// nothing: archive import and the demo seed create through it.
func (s *Service) Create(ctx context.Context, createdBy string, in Input) (Recipe, error) {
	return s.create(ctx, createdBy, in, false)
}

// CreateAnnounced is Create for a recipe a person adds through the app, the
// API or MCP: it also queues the recipe for the daily digest, in the same
// transaction.
func (s *Service) CreateAnnounced(ctx context.Context, createdBy string, in Input) (Recipe, error) {
	return s.create(ctx, createdBy, in, true)
}

func (s *Service) create(ctx context.Context, createdBy string, in Input, announce bool) (Recipe, error) {
	in, err := trimInput(in)
	if err != nil {
		return Recipe{}, err
	}
	tags := NormalizeTags(in.Tags)
	targets, err := resolveRefs(in.IngredientGroups, in.Steps)
	if err != nil {
		return Recipe{}, err
	}
	if err := ValidatePhotos(in.Steps, nil); err != nil {
		return Recipe{}, err
	}
	var id string
	err = db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		slug, err := uniqueSlug(ctx, q, Slugify(in.Title))
		if err != nil {
			return err
		}
		id = uuid.NewV7().String()
		now := db.FormatTime(s.now())
		if _, err := q.InsertRecipe(ctx, sqlc.InsertRecipeParams{
			ID:              id,
			Slug:            slug,
			Title:           in.Title,
			Description:     in.Description,
			Servings:        int64(in.Servings),
			PrepMinutes:     db.Conv[int64](in.PrepMinutes),
			CookMinutes:     db.Conv[int64](in.CookMinutes),
			SourceUrl:       in.SourceURL,
			SourceName:      nonEmpty(trimmed(in.SourceName)),
			CreatedBy:       createdBy,
			CreatedAt:       now,
			UpdatedBy:       createdBy,
			UpdatedAt:       now,
			EditPolicy:      in.EditPolicy.toDB(),
			AnnouncePending: announce,
		}); err != nil {
			return fmt.Errorf("insert recipe: %w", err)
		}
		if err := writeChildren(ctx, q, id, in, targets); err != nil {
			return err
		}
		if err := writeTags(ctx, q, id, tags); err != nil {
			return err
		}
		return reindex(ctx, q, id, in, tags)
	})
	if err != nil {
		return Recipe{}, err
	}
	return s.ByID(ctx, id)
}

// Update replaces every editable field of the recipe id - title,
// description, servings, prep and cook minutes, source URL, edit policy -
// along with all its child rows (ingredient groups, ingredients, steps,
// tags), keeping its slug and creation metadata. An empty in.EditPolicy
// keeps the stored policy. actor is recorded as the editor. Errors:
// ErrNotFound, ErrEditForbidden (actor may not edit, or may not change the
// policy).
func (s *Service) Update(ctx context.Context, id string, actor user.User, in Input) (Recipe, error) {
	in, err := trimInput(in)
	if err != nil {
		return Recipe{}, err
	}
	tags := NormalizeTags(in.Tags)
	targets, err := resolveRefs(in.IngredientGroups, in.Steps)
	if err != nil {
		return Recipe{}, err
	}
	err = db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := GuardEdit(ctx, q, actor, id)
		if err != nil {
			return err
		}
		imgs, err := q.ListImagesByRecipe(ctx, id)
		if err != nil {
			return fmt.Errorf("list images: %w", err)
		}
		imageIDs := make(map[string]struct{}, len(imgs))
		for _, im := range imgs {
			imageIDs[im.ID] = struct{}{}
		}
		if in.Steps, err = dropDeletedPhotos(ctx, q, in.Steps, imageIDs); err != nil {
			return err
		}
		if err := ValidatePhotos(in.Steps, imageIDs); err != nil {
			return err
		}
		policy := policyFromDB(row.EditPolicy)
		if in.EditPolicy != "" && in.EditPolicy != policy {
			if !CanChangePolicy(actor, guarded(row)) {
				return ErrEditForbidden
			}
			policy = in.EditPolicy
		}
		now := db.FormatTime(s.now())
		if _, err := q.UpdateRecipe(ctx, sqlc.UpdateRecipeParams{
			ID:          id,
			Title:       in.Title,
			Description: in.Description,
			Servings:    int64(in.Servings),
			PrepMinutes: db.Conv[int64](in.PrepMinutes),
			CookMinutes: db.Conv[int64](in.CookMinutes),
			SourceUrl:   in.SourceURL,
			SourceName:  nonEmpty(trimmed(in.SourceName)),
			UpdatedBy:   actor.ID,
			UpdatedAt:   now,
			EditPolicy:  policy.toDB(),
		}); err != nil {
			return fmt.Errorf("update recipe: %w", err)
		}
		if err := q.DeleteIngredientGroupsByRecipe(ctx, id); err != nil {
			return fmt.Errorf("delete ingredient groups: %w", err)
		}
		if err := q.DeleteStepsByRecipe(ctx, id); err != nil {
			return fmt.Errorf("delete steps: %w", err)
		}
		if err := q.DeleteRecipeTags(ctx, id); err != nil {
			return fmt.Errorf("delete recipe tags: %w", err)
		}
		if err := writeChildren(ctx, q, id, in, targets); err != nil {
			return err
		}
		if err := writeTags(ctx, q, id, tags); err != nil {
			return err
		}
		if err := q.DeleteOrphanTags(ctx); err != nil {
			return fmt.Errorf("delete orphan tags: %w", err)
		}
		return reindex(ctx, q, id, in, tags)
	})
	if err != nil {
		return Recipe{}, err
	}
	return s.ByID(ctx, id)
}

// Delete removes the recipe id and all of its children (via ON DELETE
// CASCADE), drops it from the search index and prunes tags left orphaned by
// the deletion. Only actor's own recipes, or any as an admin. Errors:
// ErrNotFound, ErrDeleteForbidden.
func (s *Service) Delete(ctx context.Context, id string, actor user.User) error {
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		row, err := q.GetRecipe(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("get recipe %s: %w", id, err)
		}
		if !CanDelete(actor, guarded(row)) {
			return ErrDeleteForbidden
		}
		rowid, err := q.GetRecipeRowID(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("get recipe rowid %s: %w", id, err)
		}
		n, err := q.DeleteRecipe(ctx, id)
		if err != nil {
			return fmt.Errorf("delete recipe %s: %w", id, err)
		}
		if n == 0 {
			return ErrNotFound
		}
		if err := q.DeleteFTS(ctx, rowid); err != nil {
			return fmt.Errorf("delete fts: %w", err)
		}
		return q.DeleteOrphanTags(ctx)
	})
	if err != nil {
		return err
	}
	if s.imageDir != "" {
		// Best effort: the rows are gone (and with them every reference to
		// the files); a leftover directory is an orphan, not an inconsistency.
		if err := os.RemoveAll(filepath.Join(s.imageDir, id)); err != nil {
			slog.Warn("recipe: remove image dir failed", "recipe", id, "err", err)
		}
	}
	return nil
}

// GuardEdit loads recipeID inside q (a transaction, or the plain queries for
// a cheap pre-check) and returns its row when actor may edit it. Errors:
// ErrNotFound, ErrEditForbidden. The image service calls it too, so the
// rule lives in one place.
func GuardEdit(ctx context.Context, q *sqlc.Queries, actor user.User, recipeID string) (sqlc.Recipe, error) {
	row, err := q.GetRecipe(ctx, recipeID)
	if errors.Is(err, sql.ErrNoRows) {
		return sqlc.Recipe{}, ErrNotFound
	}
	if err != nil {
		return sqlc.Recipe{}, fmt.Errorf("get recipe %s: %w", recipeID, err)
	}
	locked, err := lockedByDefault(ctx, q)
	if err != nil {
		return sqlc.Recipe{}, err
	}
	if !CanEdit(actor, guarded(row), locked) {
		return sqlc.Recipe{}, ErrEditForbidden
	}
	return row, nil
}

func guarded(row sqlc.Recipe) Guarded {
	return Guarded{CreatedBy: row.CreatedBy, Policy: policyFromDB(row.EditPolicy)}
}

func lockedByDefault(ctx context.Context, q *sqlc.Queries) (bool, error) {
	s, err := q.GetInstanceSettings(ctx)
	if err != nil {
		return false, fmt.Errorf("get instance settings: %w", err)
	}
	return s.RecipesLockedByDefault, nil
}

// FillCaller sets r's caller-dependent fields for actor: the favorite star,
// actor's own tasty mark and, through FillAccess, what actor may do. REST
// and MCP both call it after loading a recipe, with the caller they
// resolved from the request - never one the request names.
func (s *Service) FillCaller(ctx context.Context, actor user.User, r *Recipe) error {
	fav, err := s.IsFavorite(ctx, actor.ID, r.ID)
	if err != nil {
		return fmt.Errorf("read favorite: %w", err)
	}
	r.Favorite = fav
	tasty, err := s.IsTasty(ctx, actor.ID, r.ID)
	if err != nil {
		return fmt.Errorf("read tasty: %w", err)
	}
	r.Tasty = tasty
	if err := s.FillAccess(ctx, actor, r); err != nil {
		return fmt.Errorf("fill access: %w", err)
	}
	return nil
}

// FillAccess sets r's Locked and Can* fields for actor. It reads the
// instance-wide default on every call, so a switch by the owner shows at once.
func (s *Service) FillAccess(ctx context.Context, actor user.User, r *Recipe) error {
	locked, err := lockedByDefault(ctx, s.q)
	if err != nil {
		return err
	}
	g := Guarded{CreatedBy: r.CreatedBy.ID, Policy: r.EditPolicy}
	r.Locked = Locked(g, locked)
	r.CanEdit = CanEdit(actor, g, locked)
	r.CanDelete = CanDelete(actor, g)
	r.CanChangePolicy = CanChangePolicy(actor, g)
	return nil
}

// ByID loads a recipe by id. It returns ErrNotFound when no such recipe
// exists.
func (s *Service) ByID(ctx context.Context, id string) (Recipe, error) {
	row, err := s.q.GetRecipe(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return Recipe{}, ErrNotFound
	}
	if err != nil {
		return Recipe{}, fmt.Errorf("get recipe %s: %w", id, err)
	}
	return s.load(ctx, row)
}

// BySlug loads a recipe by slug. It returns ErrNotFound when no such recipe
// exists.
func (s *Service) BySlug(ctx context.Context, slug string) (Recipe, error) {
	row, err := s.q.GetRecipeBySlug(ctx, slug)
	if errors.Is(err, sql.ErrNoRows) {
		return Recipe{}, ErrNotFound
	}
	if err != nil {
		return Recipe{}, fmt.Errorf("get recipe by slug %s: %w", slug, err)
	}
	return s.load(ctx, row)
}

// TagsFor returns the tags carried by the recipes p's filters match, each
// with how many of those recipes carry it, most used first. Sort, Page and
// Limit are ignored. Given the same filters as the grid, every tag it
// returns narrows that grid and none empties it.
func (s *Service) TagsFor(ctx context.Context, p ListParams) ([]TagCount, error) {
	rows, err := s.q.ListTagCounts(ctx, p.filter())
	if err != nil {
		return nil, fmt.Errorf("list tags: %w", err)
	}
	out := make([]TagCount, len(rows))
	for i, r := range rows {
		out[i] = TagCount{Name: r.Name, Count: int(r.Count)}
	}
	return out, nil
}

// Authors returns everyone who wrote at least one recipe, together with how
// many they wrote, most recipes first. Somebody who has only edited other
// people's recipes is not among them: the filter this feeds narrows by
// created_by.
func (s *Service) Authors(ctx context.Context) ([]AuthorCount, error) {
	rows, err := s.q.ListAuthorsWithCount(ctx)
	if err != nil {
		return nil, fmt.Errorf("list authors: %w", err)
	}
	out := make([]AuthorCount, len(rows))
	for i, r := range rows {
		out[i] = AuthorCount{
			Person: Person{ID: r.ID, Username: r.Username, DisplayName: r.DisplayName, Color: r.Color, AvatarID: r.AvatarID},
			Count:  int(r.RecipeCount),
		}
	}
	return out, nil
}

// CountsByCreator returns how many recipes each person wrote.
func (s *Service) CountsByCreator(ctx context.Context) (map[string]int, error) {
	rows, err := s.q.CountRecipesByCreator(ctx)
	if err != nil {
		return nil, fmt.Errorf("count recipes by creator: %w", err)
	}
	out := make(map[string]int, len(rows))
	for _, r := range rows {
		out[r.CreatedBy] = int(r.Recipes)
	}
	return out, nil
}

// LastTitlesByCreator returns the title of each person's most recently
// updated recipe.
func (s *Service) LastTitlesByCreator(ctx context.Context) (map[string]string, error) {
	rows, err := s.q.LastRecipeTitleByCreator(ctx)
	if err != nil {
		return nil, fmt.Errorf("last recipe titles: %w", err)
	}
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		out[r.CreatedBy] = r.Title
	}
	return out, nil
}

// LatestRecipe is one of a person's newest recipes as the people list shows it.
type LatestRecipe struct {
	ID           string             `json:"id" doc:"Recipe id"`
	Slug         string             `json:"slug" doc:"The recipe's URL slug"`
	Title        string             `json:"title" doc:"Recipe title"`
	CoverImageID *string            `json:"coverImageId" nullable:"true" doc:"The cover photo, served at /images/{id}/{coverImageId}/thumb.jpg; null when it has none"`
	CoverWidth   *int               `json:"coverWidth" nullable:"true" doc:"The cover's width in pixels; null without a cover"`
	CoverHeight  *int               `json:"coverHeight" nullable:"true" doc:"The cover's height in pixels; null without a cover"`
	CoverFocus   OrNull[ImageFocus] `json:"coverFocus" doc:"The cover's focus point; null without a cover"`
}

// LatestByCreator returns each person's four newest created recipes, newest
// created first; people without recipes are absent.
func (s *Service) LatestByCreator(ctx context.Context) (map[string][]LatestRecipe, error) {
	rows, err := s.q.LatestRecipesByCreator(ctx)
	if err != nil {
		return nil, fmt.Errorf("latest recipes by creator: %w", err)
	}
	out := map[string][]LatestRecipe{}
	for _, r := range rows {
		out[r.CreatedBy] = append(out[r.CreatedBy], LatestRecipe{
			ID: r.ID, Slug: r.Slug, Title: r.Title, CoverImageID: r.CoverImageID,
			CoverWidth: db.Conv[int](r.CoverWidth), CoverHeight: db.Conv[int](r.CoverHeight), CoverFocus: FocusOf(r.CoverFocusX, r.CoverFocusY),
		})
	}
	return out, nil
}

// Count returns how many recipes exist.
func (s *Service) Count(ctx context.Context) (int, error) {
	n, err := s.q.CountRecipes(ctx, sqlc.RecipeFilter{})
	if err != nil {
		return 0, fmt.Errorf("count recipes: %w", err)
	}
	return int(n), nil
}

// SetFavorite marks recipeID as favorited (on=true) or removes it
// (on=false) for userID. Setting the same state twice is not an error: the
// star is a state, not an event. Both branches key on userID directly, not
// on anything derived from recipeID or an ambient value, so a caller can
// only ever change its own favorites.
//
// Starring (on=true) returns ErrNotFound for a recipe that doesn't exist -
// checked explicitly, the same way Update and Delete check first, rather
// than letting the insert fail: favorites.recipe_id has a foreign key to
// recipes(id), and INSERT OR IGNORE only ignores its own uniqueness
// conflict (a duplicate (user_id, recipe_id) row), not a foreign key
// violation, so an unchecked insert against a missing recipe would surface
// as a raw constraint-violation error instead of the caller-facing
// ErrNotFound the handler maps to 404. Unstarring (on=false) is not
// checked this way on purpose: deleting a favorite that was never there,
// or whose recipe is already gone, is not an error - it's the same
// "already in the desired state" idempotency DELETE gives everywhere else
// in this package.
func (s *Service) SetFavorite(ctx context.Context, userID, recipeID string, on bool) error {
	if on {
		if _, err := s.q.GetRecipe(ctx, recipeID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("get recipe %s: %w", recipeID, err)
		}
		if err := s.q.SetFavorite(ctx, sqlc.SetFavoriteParams{
			UserID: userID, RecipeID: recipeID, CreatedAt: db.FormatTime(s.now()),
		}); err != nil {
			return fmt.Errorf("set favorite: %w", err)
		}
		return nil
	}
	if err := s.q.DeleteFavorite(ctx, sqlc.DeleteFavoriteParams{UserID: userID, RecipeID: recipeID}); err != nil {
		return fmt.Errorf("delete favorite: %w", err)
	}
	return nil
}

// IsFavorite reports whether userID has favorited recipeID. An empty
// userID always reports false without querying, the same guard toCards
// applies to the per-page favorite batch - unauthenticated callers must
// never be told anything is favorited.
func (s *Service) IsFavorite(ctx context.Context, userID, recipeID string) (bool, error) {
	if userID == "" {
		return false, nil
	}
	mine, err := s.favoritesOf(ctx, userID, []string{recipeID})
	if err != nil {
		return false, err
	}
	return mine[recipeID], nil
}

// favoritesOf returns which of ids userID favorited, in one query.
func (s *Service) favoritesOf(ctx context.Context, userID string, ids []string) (map[string]bool, error) {
	idsJSON, err := json.Marshal(ids)
	if err != nil {
		return nil, fmt.Errorf("marshal recipe ids: %w", err)
	}
	rows, err := s.q.ListFavoriteRecipeIDs(ctx, sqlc.ListFavoriteRecipeIDsParams{
		UserID: userID, RecipeIds: string(idsJSON),
	})
	if err != nil {
		return nil, fmt.Errorf("list favorite recipe ids: %w", err)
	}
	mine := make(map[string]bool, len(rows))
	for _, id := range rows {
		mine[id] = true
	}
	return mine, nil
}

// load assembles a Recipe from its row plus child tables.
func (s *Service) load(ctx context.Context, row sqlc.Recipe) (Recipe, error) {
	groups, err := s.q.ListIngredientGroupsByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list ingredient groups: %w", err)
	}
	ingredients, err := s.q.ListIngredientsByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list ingredients: %w", err)
	}
	steps, err := s.q.ListStepsByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list steps: %w", err)
	}
	refRows, err := s.q.ListStepReferencesByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list step references: %w", err)
	}
	timeRows, err := s.q.ListStepTimesByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list step times: %w", err)
	}
	photoRows, err := s.q.ListStepPhotosByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list step photos: %w", err)
	}
	tagNames, err := s.q.ListTagNamesByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list tags: %w", err)
	}
	authors, err := s.q.GetRecipeAuthors(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("get recipe authors: %w", err)
	}
	tastyRows, err := s.q.ListTastyUsers(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list tasty users: %w", err)
	}
	imgRows, err := s.q.ListImagesByRecipe(ctx, row.ID)
	if err != nil {
		return Recipe{}, fmt.Errorf("list images: %w", err)
	}
	created, err := db.ParseTime(row.CreatedAt)
	if err != nil {
		return Recipe{}, err
	}
	updated, err := db.ParseTime(row.UpdatedAt)
	if err != nil {
		return Recipe{}, err
	}

	byGroup := make(map[string][]Ingredient, len(groups))
	for _, g := range groups {
		byGroup[g.ID] = []Ingredient{}
	}
	for _, ing := range ingredients {
		byGroup[ing.GroupID] = append(byGroup[ing.GroupID], Ingredient{
			Quantity: ing.Quantity,
			Unit:     ing.Unit,
			Name:     ing.Name,
			Note:     ing.Note,
		})
	}
	outGroups := make([]IngredientGroup, len(groups))
	for i, g := range groups {
		outGroups[i] = IngredientGroup{Name: g.Name, Ingredients: byGroup[g.ID]}
	}

	refsByStep := make(map[string][]IngredientRef, len(steps))
	for _, r := range refRows {
		refsByStep[r.StepID] = append(refsByStep[r.StepID], IngredientRef{
			Word:           r.Word,
			GroupName:      r.GroupName,
			IngredientName: r.IngredientName,
		})
	}
	timesByStep := make(map[string][]StepTime, len(steps))
	for _, r := range timeRows {
		timesByStep[r.StepID] = append(timesByStep[r.StepID], StepTime{
			Phrase:     r.Phrase,
			Seconds:    int(r.Seconds),
			MaxSeconds: db.Conv[int](r.MaxSeconds),
		})
	}
	photosByStep := make(map[string][]StepPhoto, len(steps))
	for _, r := range photoRows {
		photosByStep[r.StepID] = append(photosByStep[r.StepID], StepPhoto{Phrase: r.Phrase, ImageID: r.ImageID})
	}
	outSteps := make([]Step, len(steps))
	for i, st := range steps {
		refs := refsByStep[st.ID]
		if refs == nil {
			// Never nil: a null here would break a GET -> PUT round-trip.
			refs = []IngredientRef{}
		}
		times := timesByStep[st.ID]
		if times == nil {
			// Never nil, for the same round-trip reason as the references.
			times = []StepTime{}
		}
		photos := photosByStep[st.ID]
		if photos == nil {
			photos = []StepPhoto{}
		}
		outSteps[i] = Step{Text: st.Text, References: refs, Times: times, Photos: photos}
	}

	// Never nil, like the steps' references: "nobody yet" is an empty list.
	tastyBy := make([]Person, len(tastyRows))
	for i, u := range tastyRows {
		tastyBy[i] = Person{ID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Color: u.Color, AvatarID: u.AvatarID}
	}

	images := make([]Image, len(imgRows))
	for i, im := range imgRows {
		if images[i], err = ToImage(im); err != nil {
			return Recipe{}, err
		}
	}

	return Recipe{
		ID:   row.ID,
		Slug: row.Slug,
		Input: Input{
			Title:            row.Title,
			Description:      row.Description,
			Servings:         int(row.Servings),
			PrepMinutes:      db.Conv[int](row.PrepMinutes),
			CookMinutes:      db.Conv[int](row.CookMinutes),
			SourceURL:        row.SourceUrl,
			SourceName:       row.SourceName,
			Tags:             tagNames,
			IngredientGroups: outGroups,
			Steps:            outSteps,
			EditPolicy:       policyFromDB(row.EditPolicy),
		},
		TotalMinutes: totalMinutes(row.PrepMinutes, row.CookMinutes),
		CoverImageID: row.CoverImageID,
		Images:       images,
		CreatedAt:    created,
		CreatedBy: Person{
			ID:          row.CreatedBy,
			Username:    authors.CreatedByUsername,
			DisplayName: authors.CreatedByDisplayName,
			Color:       authors.CreatedByColor,
			AvatarID:    authors.CreatedByAvatarID,
		},
		UpdatedAt: updated,
		UpdatedBy: Person{
			ID:          row.UpdatedBy,
			Username:    authors.UpdatedByUsername,
			DisplayName: authors.UpdatedByDisplayName,
			Color:       authors.UpdatedByColor,
			AvatarID:    authors.UpdatedByAvatarID,
		},
		TastyCount: len(tastyBy),
		TastyBy:    tastyBy,
	}, nil
}

// writeChildren inserts the ingredient groups (with their ingredients) and
// steps of in under recipeID, in order, then the step references targets
// resolved against those same groups and steps.
func writeChildren(ctx context.Context, q *sqlc.Queries, recipeID string, in Input, targets map[[2]int]refTarget) error {
	// The ids minted for the ingredients are what the references point at, so
	// remember them while inserting rather than querying them back.
	ingredientIDs := make(map[refTarget]string, len(in.IngredientGroups))
	for gi, group := range in.IngredientGroups {
		groupID := uuid.NewV7().String()
		if err := q.InsertIngredientGroup(ctx, sqlc.InsertIngredientGroupParams{
			ID:       groupID,
			RecipeID: recipeID,
			Name:     nonEmpty(group.Name),
			Position: int64(gi),
		}); err != nil {
			return fmt.Errorf("insert ingredient group: %w", err)
		}
		for ii, ing := range group.Ingredients {
			ingredientID := uuid.NewV7().String()
			ingredientIDs[refTarget{Group: gi, Ingredient: ii}] = ingredientID
			if err := q.InsertIngredient(ctx, sqlc.InsertIngredientParams{
				ID:       ingredientID,
				GroupID:  groupID,
				Quantity: ing.Quantity,
				Unit:     nonEmpty(ing.Unit),
				Name:     ing.Name,
				Note:     nonEmpty(ing.Note),
				Position: int64(ii),
			}); err != nil {
				return fmt.Errorf("insert ingredient: %w", err)
			}
		}
	}
	for si, step := range in.Steps {
		stepID := uuid.NewV7().String()
		if err := q.InsertStep(ctx, sqlc.InsertStepParams{
			ID:       stepID,
			RecipeID: recipeID,
			Position: int64(si),
			Text:     step.Text,
		}); err != nil {
			return fmt.Errorf("insert step: %w", err)
		}
		// References come after the step because they need its id.
		for ri, ref := range step.References {
			// Both lookups are checked rather than taking the zero value. A
			// missing key yields refTarget{0, 0} and then the first ingredient
			// of the first group - the one place in this feature that could
			// write a reference pointing at an ingredient nobody named. It
			// cannot happen today, because resolveRefs fills every key or
			// fails the whole write, but "no reference" is the only failure
			// this feature is allowed to have, so a wrong one stops the save.
			target, ok := targets[[2]int{si, ri}]
			if !ok {
				return fmt.Errorf("step %d reference %d: not resolved", si, ri)
			}
			ingredientID, ok := ingredientIDs[target]
			if !ok {
				return fmt.Errorf("step %d reference %d: resolved to ingredient %d of group %d, which was not written", si, ri, target.Ingredient, target.Group)
			}
			if err := q.InsertStepReference(ctx, sqlc.InsertStepReferenceParams{
				StepID:       stepID,
				IngredientID: ingredientID,
				Word:         strings.TrimSpace(ref.Word),
				Position:     int64(ri),
			}); err != nil {
				return fmt.Errorf("insert step reference: %w", err)
			}
		}
		for ti, tm := range step.Times {
			if err := q.InsertStepTime(ctx, sqlc.InsertStepTimeParams{
				StepID:     stepID,
				Phrase:     strings.TrimSpace(tm.Phrase),
				Seconds:    int64(tm.Seconds),
				MaxSeconds: db.Conv[int64](tm.MaxSeconds),
				Position:   int64(ti),
			}); err != nil {
				return fmt.Errorf("insert step time: %w", err)
			}
		}
		for pi, ph := range step.Photos {
			if err := q.InsertStepPhoto(ctx, sqlc.InsertStepPhotoParams{
				StepID:   stepID,
				ImageID:  ph.ImageID,
				Phrase:   strings.TrimSpace(ph.Phrase),
				Position: int64(pi),
			}); err != nil {
				return fmt.Errorf("insert step photo: %w", err)
			}
		}
	}
	return nil
}

// writeTags upserts each of tags and links it to recipeID.
func writeTags(ctx context.Context, q *sqlc.Queries, recipeID string, tags []string) error {
	for _, tag := range tags {
		tagID, err := q.UpsertTag(ctx, sqlc.UpsertTagParams{
			ID:   uuid.NewV7().String(),
			Name: tag,
		})
		if err != nil {
			return fmt.Errorf("upsert tag %q: %w", tag, err)
		}
		if err := q.SetRecipeTag(ctx, sqlc.SetRecipeTagParams{
			RecipeID: recipeID,
			TagID:    tagID,
		}); err != nil {
			return fmt.Errorf("set recipe tag %q: %w", tag, err)
		}
	}
	return nil
}

// reindex rebuilds the full-text entries for recipeID from in and tags.
func reindex(ctx context.Context, q *sqlc.Queries, recipeID string, in Input, tags []string) error {
	rowid, err := q.GetRecipeRowID(ctx, recipeID)
	if err != nil {
		return fmt.Errorf("get recipe rowid: %w", err)
	}
	if err := q.DeleteFTS(ctx, rowid); err != nil {
		return fmt.Errorf("delete fts: %w", err)
	}
	var names []string
	for _, group := range in.IngredientGroups {
		for _, ing := range group.Ingredients {
			names = append(names, ing.Name)
		}
	}
	if err := q.InsertFTS(ctx, sqlc.InsertFTSParams{
		Rowid:       rowid,
		Title:       in.Title,
		Description: in.Description,
		Ingredients: strings.Join(names, " "),
		Tags:        strings.Join(tags, " "),
	}); err != nil {
		return fmt.Errorf("insert fts: %w", err)
	}
	return nil
}

// TrimText trims surrounding whitespace and a byte order mark, which a paste
// from some editors carries and which is not whitespace to TrimSpace.
func TrimText(s string) string {
	return strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' })
}

// BlankError says a title, ingredient name or step text is empty once
// trimmed. The schema pattern \S cannot see it for non-ASCII spaces (Go's \S
// is ASCII only), so the service re-checks after trimming; Where is the
// JSON path of the field.
type BlankError struct{ Where string }

func (e *BlankError) Error() string { return strings.TrimPrefix(e.Where, "body.") + " is blank" }

// trimInput trims every text field (title, description, group names and
// each ingredient's name, unit and note, step text) before it is
// stored, copying the slices so the caller's input stays as it was. A field
// left empty is a *BlankError.
func trimInput(in Input) (Input, error) {
	if in.Title = TrimText(in.Title); in.Title == "" {
		return in, &BlankError{"body.title"}
	}
	in.Description = TrimText(in.Description)
	in.IngredientGroups = slices.Clone(in.IngredientGroups)
	for i := range in.IngredientGroups {
		g := &in.IngredientGroups[i]
		g.Name = trimmed(g.Name)
		g.Ingredients = slices.Clone(g.Ingredients)
		for j := range g.Ingredients {
			ing := &g.Ingredients[j]
			if ing.Name = TrimText(ing.Name); ing.Name == "" {
				return in, &BlankError{fmt.Sprintf("body.ingredientGroups[%d].ingredients[%d].name", i, j)}
			}
			ing.Unit, ing.Note = trimmed(ing.Unit), trimmed(ing.Note)
		}
	}
	in.Steps = slices.Clone(in.Steps)
	for i := range in.Steps {
		if in.Steps[i].Text = TrimText(in.Steps[i].Text); in.Steps[i].Text == "" {
			return in, &BlankError{fmt.Sprintf("body.steps[%d].text", i)}
		}
	}
	return in, nil
}

// trimmed is TrimText for optional text, so a value made of spaces is
// stored as absent (through nonEmpty) rather than as an invisible one.
func trimmed(p *string) *string {
	if p == nil {
		return nil
	}
	s := TrimText(*p)
	return &s
}

// nonEmpty turns a pointer to an empty string into nil, so optional text
// columns store NULL rather than "".
func nonEmpty(p *string) *string {
	if p == nil || *p == "" {
		return nil
	}
	return p
}

// ToImage maps a stored photo to its API shape.
func ToImage(im sqlc.Image) (Image, error) {
	created, err := db.ParseTime(im.CreatedAt)
	if err != nil {
		return Image{}, fmt.Errorf("image %s: %w", im.ID, err)
	}
	return Image{
		ID: im.ID, Width: int(im.Width), Height: int(im.Height), Position: int(im.Position),
		Focus: ImageFocus{X: im.FocusX, Y: im.FocusY}, SizeBytes: im.SizeBytes, CreatedAt: created,
	}, nil
}
