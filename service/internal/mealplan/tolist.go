package mealplan

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/ingredient"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// ToListPick is a recipe entry to put on a list with the ingredients to
// include.
type ToListPick struct {
	EntryID string                    `json:"entryId"`
	Include []shopping.IngredientPick `json:"include"`
}

// ToList is what ToList puts where: exactly one of ListID (an existing list
// the caller can access) and NewListName (a new list of the caller's).
type ToList struct {
	ListID      *string      `json:"listId,omitempty"`
	NewListName *string      `json:"newListName,omitempty"`
	Picks       []ToListPick `json:"picks"`
	// AlsoListed skips an entry only when it is on this list already, so
	// one entry can go on a second list (its ⋯ "Auf eine Liste…"), and
	// replaces its block there when that has no items left; without it an
	// entry on any list the caller can access is skipped, as bulk callers
	// and MCP expect.
	AlsoListed bool `json:"alsoListed,omitempty"`
}

// ToList puts recipe entries of a plan on a list at their planned servings,
// linked so later plan changes follow. An entry already on a list the caller
// can access is skipped (with AlsoListed, only one already on this list);
// one only on lists they cannot access is added, so two people shopping
// separately each get it. Returns the plan for from..to and the list's id.
func (s *Service) ToList(ctx context.Context, userID, planID, from, to string, in ToList) (Plan, string, error) {
	if (in.ListID == nil) == (in.NewListName == nil) {
		return Plan{}, "", shopping.InvalidAt("listId", problem.NeedsExactlyOne, "give either a list or a new list name")
	}
	if len(in.Picks) == 0 {
		return Plan{}, "", invalid(problem.Required, "pick at least one entry")
	}
	var name string
	if in.NewListName != nil {
		var err error
		if name, err = shopping.Clean("newListName", *in.NewListName, 80); err != nil {
			return Plan{}, "", err
		}
	}
	var listID string
	p, err := s.mutate(ctx, userID, planID, from, to, func(q *sqlc.Queries) error {
		if in.ListID != nil {
			listID = *in.ListID
		} else {
			listID = newID()
			now := s.stamp()
			if err := q.InsertShoppingList(ctx, sqlc.InsertShoppingListParams{ID: listID, Name: name, CreatedBy: userID, CreatedAt: now, UpdatedAt: now, UpdatedBy: &userID}); err != nil {
				return fmt.Errorf("insert shopping list: %w", err)
			}
		}
		links, err := q.ListMealPlanEntryLists(ctx, sqlc.ListMealPlanEntryListsParams{PlanID: planID, UserID: userID})
		if err != nil {
			return fmt.Errorf("list meal plan entry lists: %w", err)
		}
		picked := map[string]bool{}
		for _, pick := range in.Picks {
			picked[pick.EntryID] = true
		}
		skip := map[string]bool{}
		for _, l := range links {
			if l.PlanEntryID == nil {
				continue
			}
			if in.AlsoListed && l.ListID == listID && !l.HasItems && picked[*l.PlanEntryID] {
				// Its block was shopped and cleared: a fresh one replaces it.
				if _, err := q.DeleteShoppingEntry(ctx, sqlc.DeleteShoppingEntryParams{ID: l.ShoppingEntryID, ListID: listID}); err != nil {
					return fmt.Errorf("replace cleared entry: %w", err)
				}
				continue
			}
			if !in.AlsoListed || l.ListID == listID {
				skip[*l.PlanEntryID] = true
			}
		}
		var adds []shopping.PlannedRecipe
		for _, pick := range in.Picks {
			e, err := liveEntry(ctx, q, planID, pick.EntryID)
			if err != nil {
				return err
			}
			if e.RecipeID == nil || e.Servings == nil {
				return invalid(problem.NotAllowed, "only a recipe goes on a list")
			}
			if skip[e.ID] {
				continue
			}
			skip[e.ID] = true
			adds = append(adds, shopping.PlannedRecipe{PlanEntryID: e.ID, RecipeID: *e.RecipeID, Servings: int(*e.Servings), Include: pick.Include})
		}
		return s.lists.AddPlanned(ctx, q, userID, listID, adds)
	})
	if err != nil {
		return Plan{}, "", err
	}
	s.lists.Hub().Publish(listID)
	return p, listID, nil
}

// PreviewEntry is a recipe entry as the "Auf die Liste" dialog offers it.
// AlreadyListed is whether it is on a list the caller can access; Day is nil
// on the tray.
type PreviewEntry struct {
	EntryID       string              `json:"entryId"`
	Day           *string             `json:"day" nullable:"true" doc:"The planned day (YYYY-MM-DD); null on the tray"`
	Title         string              `json:"title"`
	Servings      int                 `json:"servings"`
	AlreadyListed bool                `json:"alreadyListed"`
	Ingredients   []PreviewIngredient `json:"ingredients" nullable:"false"`
}

// PreviewIngredient is one recipe ingredient, by group and position, its
// quantity scaled to the planned servings; Staple is whether it is a staple
// of the plan.
type PreviewIngredient struct {
	Group    int      `json:"group"`
	Index    int      `json:"index"`
	Name     string   `json:"name"`
	Quantity *float64 `json:"quantity,omitempty"`
	Unit     *string  `json:"unit,omitempty"`
	Staple   bool     `json:"staple"`
}

// Preview lists the recipe entries from..to (and the tray when tray is set)
// with what ToList would put on a list for each. A recipe planned twice is
// read once; one deleted meanwhile is left out.
func (s *Service) Preview(ctx context.Context, userID, planID, from, to string, tray bool) ([]PreviewEntry, error) {
	p, err := s.Get(ctx, userID, planID, from, to)
	if err != nil {
		return nil, err
	}
	pv, err := s.previewer(ctx, planID)
	if err != nil {
		return nil, err
	}
	out := []PreviewEntry{}
	for _, e := range p.Entries {
		if e.Day == nil && !tray {
			continue
		}
		pe, ok, err := pv.entry(ctx, e)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, pe)
		}
	}
	return out, nil
}

// PreviewOne is Preview for one recipe entry, whatever its day, the tray
// included; a free text is ErrInvalid.
func (s *Service) PreviewOne(ctx context.Context, userID, planID, entryID string) (PreviewEntry, error) {
	e, err := liveEntry(ctx, s.q, planID, entryID)
	if err != nil {
		return PreviewEntry{}, err
	}
	// The plan read proves access and says which lists the entry is on; the
	// tray comes with any range, so a tray entry reads one day.
	day := s.today(ctx)
	if e.Day != nil {
		day = *e.Day
	}
	p, err := s.Get(ctx, userID, planID, day, day)
	if err != nil {
		return PreviewEntry{}, err
	}
	pv, err := s.previewer(ctx, planID)
	if err != nil {
		return PreviewEntry{}, err
	}
	for _, en := range p.Entries {
		if en.ID != entryID {
			continue
		}
		pe, ok, err := pv.entry(ctx, en)
		if err != nil {
			return PreviewEntry{}, err
		}
		if ok {
			return pe, nil
		}
	}
	return PreviewEntry{}, invalid(problem.NotAllowed, "only a recipe goes on a list")
}

// previewer builds preview entries against one plan's staples, reading each
// recipe once.
type previewer struct {
	q        *sqlc.Queries
	isStaple map[string]bool
	recipes  map[string]*previewRecipe // nil: deleted
}

type previewRecipe struct {
	servings float64
	groups   []recipe.IngredientGroup
}

func (s *Service) previewer(ctx context.Context, planID string) (*previewer, error) {
	staples, err := s.staples(ctx, planID)
	if err != nil {
		return nil, err
	}
	pv := &previewer{q: s.q, isStaple: map[string]bool{}, recipes: map[string]*previewRecipe{}}
	for _, st := range staples {
		pv.isStaple[st.NameKey] = true
	}
	return pv, nil
}

// entry is e's preview; false for a free text or a recipe deleted since the
// plan was read.
func (pv *previewer) entry(ctx context.Context, e PlanEntry) (PreviewEntry, bool, error) {
	if e.RecipeID == nil || e.Servings == nil {
		return PreviewEntry{}, false, nil
	}
	rec, seen := pv.recipes[*e.RecipeID]
	if !seen {
		row, err := pv.q.GetRecipe(ctx, *e.RecipeID)
		switch {
		case errors.Is(err, sql.ErrNoRows):
		case err != nil:
			return PreviewEntry{}, false, fmt.Errorf("get recipe: %w", err)
		default:
			groups, err := recipe.IngredientGroups(ctx, pv.q, row.ID)
			if err != nil {
				return PreviewEntry{}, false, err
			}
			rec = &previewRecipe{servings: float64(row.Servings), groups: groups}
		}
		pv.recipes[*e.RecipeID] = rec
	}
	if rec == nil {
		return PreviewEntry{}, false, nil
	}
	pe := PreviewEntry{EntryID: e.ID, Day: e.Day, Title: e.Title, Servings: *e.Servings, AlreadyListed: len(e.Lists) > 0, Ingredients: []PreviewIngredient{}}
	for g, grp := range rec.groups {
		for i, ing := range grp.Ingredients {
			pi := PreviewIngredient{Group: g, Index: i, Name: ing.Name, Unit: ing.Unit, Staple: pv.isStaple[ingredient.Key(ing.Name)]}
			if ing.Quantity != nil {
				v := shopping.Scaled(*ing.Quantity, rec.servings, float64(*e.Servings))
				pi.Quantity = &v
			}
			pe.Ingredients = append(pe.Ingredients, pi)
		}
	}
	return pe, true, nil
}
