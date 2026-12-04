package recipe

import (
	"context"
	"fmt"

	"github.com/s-frei/rezepte/service/internal/db/sqlc"
)

// IngredientGroups loads a recipe's ingredient groups in order, each with its
// ingredients in order (never nil). groups[g].Ingredients[i] is the
// ingredient a (group, index) pick addresses (shopping.IngredientPick), so
// the recipe page, the lists and the plan preview all read it from here.
func IngredientGroups(ctx context.Context, q *sqlc.Queries, recipeID string) ([]IngredientGroup, error) {
	groups, err := q.ListIngredientGroupsByRecipe(ctx, recipeID)
	if err != nil {
		return nil, fmt.Errorf("list ingredient groups: %w", err)
	}
	ingredients, err := q.ListIngredientsByRecipe(ctx, recipeID)
	if err != nil {
		return nil, fmt.Errorf("list ingredients: %w", err)
	}
	at := make(map[string]int, len(groups))
	out := make([]IngredientGroup, len(groups))
	for i, g := range groups {
		at[g.ID] = i
		out[i] = IngredientGroup{Name: g.Name, Ingredients: []Ingredient{}}
	}
	for _, ing := range ingredients {
		i, ok := at[ing.GroupID]
		if !ok {
			continue
		}
		out[i].Ingredients = append(out[i].Ingredients, Ingredient{Quantity: ing.Quantity, Unit: ing.Unit, Name: ing.Name, Note: ing.Note})
	}
	return out, nil
}
