package mcpserver

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// maxShoppingLines is how many lines one add_shopping_items call takes.
const maxShoppingLines = 50

// maxItemIDs is how many item ids one call ticks or removes, as REST's
// maxItems on itemIds in shopping/handler.go.
const maxItemIDs = 500

func init() {
	inputs["add_recipe_to_shopping_list"] = input[addRecipeIn](func(p map[string]*jsonschema.Schema) {
		p["servings"].Minimum, p["servings"].Maximum = new(1.0), new(99.0)
		p["ingredients"].MinItems = new(1)
		pick := p["ingredients"].Items.Properties
		pick["group"].Minimum, pick["group"].Description = new(0.0), "The ingredient group, counted from 0, as in get_recipe"
		pick["index"].Minimum, pick["index"].Description = new(0.0), "The ingredient within its group, counted from 0"
	})
	inputs["add_shopping_items"] = input[addItemsIn](func(p map[string]*jsonschema.Schema) {
		p["items"].MinItems, p["items"].MaxItems = new(1), new(maxShoppingLines)
	})
	inputs["check_shopping_items"] = input[checkItemsIn](itemIDBounds)
	inputs["remove_shopping_items"] = input[itemIDsIn](itemIDBounds)
	tools = append(tools,
		tool{auth.ScopeListsRead, addListShoppingLists},
		tool{auth.ScopeListsRead, addGetShoppingList},
		tool{auth.ScopeListsWrite, addCreateShoppingList},
		tool{auth.ScopeListsWrite, addRecipeToShoppingList},
		tool{auth.ScopeListsWrite, addShoppingItems},
		tool{auth.ScopeListsWrite, addCheckShoppingItems},
		tool{auth.ScopeListsWrite, addRemoveShoppingItems},
		tool{auth.ScopeListsWrite, addClearCheckedShoppingItems},
		tool{auth.ScopeListsWrite, addRemoveRecipeFromShoppingList},
		tool{auth.ScopeListsWrite, addDeleteShoppingList},
	)
}

type listIn struct {
	ListID string `json:"listId" jsonschema:"The shopping list's id, from list_shopping_lists"`
}

type itemIDsIn struct {
	listIn
	ItemIDs []string `json:"itemIds" jsonschema:"Item ids from get_shopping_list"`
}

type listEntryIn struct {
	listIn
	EntryID string `json:"entryId" jsonschema:"The recipe's entry id on the list, from get_shopping_list"`
}

type checkItemsIn struct {
	itemIDsIn
	Checked bool `json:"checked" jsonschema:"true to tick the items off, false to untick them"`
}

type addRecipeIn struct {
	listIn
	RecipeID    string                    `json:"recipeId,omitempty" jsonschema:"The recipe's id"`
	Slug        string                    `json:"slug,omitempty" jsonschema:"The recipe's slug, as in its URL"`
	Servings    *int                      `json:"servings,omitempty" jsonschema:"Servings to shop for, 1 to 99; defaults to the recipe's own"`
	Ingredients []shopping.IngredientPick `json:"ingredients,omitempty" jsonschema:"Which ingredients to add, by group and index as in get_recipe, both counted from 0; defaults to all of them"`
}

type addItemsIn struct {
	listIn
	Items []string `json:"items" jsonschema:"1 to 50 lines, each as typed in the app, e.g. 2 l Milch"`
}

// itemIDBounds makes itemIds non-empty: an empty list would succeed and
// change nothing, and the model would report the items handled.
func itemIDBounds(p map[string]*jsonschema.Schema) {
	p["itemIds"].MinItems, p["itemIds"].MaxItems = new(1), new(maxItemIDs)
}

// shoppingError is toolError for the shopping service's refusals.
func shoppingError(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, shopping.ErrNotFound):
		return errors.New("shopping list not found")
	case errors.Is(err, shopping.ErrInvalid), errors.Is(err, shopping.ErrRecipeNotFound):
		return err
	}
	return toolError(ctx, err)
}

func addListShoppingLists(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "list_shopping_lists",
		Description: "List the token owner's shopping lists, most recently changed first, with their open and done row counts, plus invitations to lists of others that are still waiting (accepting is app-only).",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, any, error) {
		lists, err := c.lists.Lists(ctx, c.user.ID)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		inv, err := c.lists.Invitations(ctx, c.user.ID)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, map[string]any{"lists": lists, "invitations": inv}, nil
	})
}

func addGetShoppingList(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "get_shopping_list",
		Description: "Read one shopping list: its recipe entries and its items. Item amounts are already scaled to each entry's servings. Items with the same nameKey are one row in the app. Each item has a department and a checked flag; its id is what check_shopping_items and remove_shopping_items take. Entry ids feed remove_recipe_from_shopping_list.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listIn) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.Get(ctx, c.user.ID, in.ListID)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addCreateShoppingList(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "create_shopping_list",
		Description: "Create an empty shopping list owned by the token owner. Sharing, renaming and deleting lists are app-only.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(false), OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
		Name string `json:"name" jsonschema:"The list's name, e.g. Weekend"`
	}) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.Create(ctx, c.user.ID, in.Name)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addRecipeToShoppingList(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "add_recipe_to_shopping_list",
		InputSchema: c.in["add_recipe_to_shopping_list"],
		Description: "Copy a recipe's ingredients onto a shopping list as one entry. Pass exactly one of recipeId or slug. Without servings the recipe's own are used; without ingredients all are added. Amounts come back already scaled to the servings, and items with the same nameKey merge into one row in the app.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(false), OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in addRecipeIn) (*mcp.CallToolResult, any, error) {
		r, err := c.recipe(ctx, "recipeId", in.RecipeID, in.Slug)
		if err != nil {
			return nil, nil, err
		}
		servings := r.Servings
		if in.Servings != nil {
			servings = *in.Servings
		}
		picks := in.Ingredients
		if len(picks) == 0 {
			for g, group := range r.IngredientGroups {
				for n := range group.Ingredients {
					picks = append(picks, shopping.IngredientPick{Group: g, Index: n})
				}
			}
		}
		if len(picks) == 0 {
			return nil, nil, fmt.Errorf("recipe %q has no ingredients; nothing was added", r.Title)
		}
		l, err := c.lists.AddRecipe(ctx, c.user.ID, in.ListID, r.ID, servings, picks)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addShoppingItems(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "add_shopping_items",
		InputSchema: c.in["add_shopping_items"],
		Description: "Add free items to a shopping list, one line each as typed in the app, e.g. \"2 l Milch\" or \"Brot\". 1 to 50 lines, all or nothing: a line that fails adds none, and the error names it. Items with the same nameKey merge into one row in the app.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(false), OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in addItemsIn) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.AddFree(ctx, c.user.ID, in.ListID, in.Items...)
		if err != nil {
			return nil, nil, fmt.Errorf("%w; nothing was added", shoppingError(ctx, err))
		}
		return nil, l, nil
	})
}

func addCheckShoppingItems(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "check_shopping_items",
		InputSchema: c.in["check_shopping_items"],
		Description: "Tick items off a shopping list, or untick them. Takes item ids from get_shopping_list; ids not on the list are ignored.",
		Annotations: &mcp.ToolAnnotations{IdempotentHint: true, DestructiveHint: new(false), OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in checkItemsIn) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.SetChecked(ctx, c.user.ID, in.ListID, in.ItemIDs, in.Checked)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addRemoveShoppingItems(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "remove_shopping_items",
		InputSchema: c.in["remove_shopping_items"],
		Description: "Delete items from a shopping list. Takes item ids from get_shopping_list; ids not on the list are ignored.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(true), IdempotentHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in itemIDsIn) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.RemoveItems(ctx, c.user.ID, in.ListID, in.ItemIDs)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addClearCheckedShoppingItems(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "clear_checked_shopping_items",
		Description: "Delete every ticked item from a shopping list, as Remove done does in the app. A recipe left with no items leaves the list.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(true), IdempotentHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listIn) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.ClearChecked(ctx, c.user.ID, in.ListID)
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addRemoveRecipeFromShoppingList(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "remove_recipe_from_shopping_list",
		Description: "Take one recipe off a shopping list with all its items. Takes an entry id from get_shopping_list. A recipe that came from a meal plan is released, so put_meal_plan_on_list adds it again.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(true), IdempotentHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listEntryIn) (*mcp.CallToolResult, any, error) {
		l, err := c.lists.RemoveEntry(ctx, c.user.ID, in.ListID, in.EntryID)
		if errors.Is(err, shopping.ErrNotFound) {
			// The service says not found for a missing list and a missing entry alike.
			if _, lerr := c.lists.Get(ctx, c.user.ID, in.ListID); lerr == nil {
				return nil, nil, errors.New("recipe not on this shopping list")
			}
		}
		if err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, l, nil
	})
}

func addDeleteShoppingList(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "delete_shopping_list",
		Description: "Delete a shopping list with everything on it. Only the person who created the list can delete it. This cannot be undone.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(true), IdempotentHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listIn) (*mcp.CallToolResult, any, error) {
		if err := c.lists.Delete(ctx, c.user.ID, in.ListID); err != nil {
			return nil, nil, shoppingError(ctx, err)
		}
		return nil, map[string]any{"deleted": in.ListID}, nil
	})
}
