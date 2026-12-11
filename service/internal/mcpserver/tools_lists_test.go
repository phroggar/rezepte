package mcpserver

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

var (
	readTools  = []string{"list_shopping_lists", "get_shopping_list"}
	writeTools = []string{"create_shopping_list", "add_recipe_to_shopping_list", "add_shopping_items", "check_shopping_items", "remove_shopping_items", "clear_checked_shopping_items", "remove_recipe_from_shopping_list", "delete_shopping_list"}
)

func (e env) list(t *testing.T) shopping.List {
	t.Helper()
	l, err := e.lists.Create(t.Context(), e.owner.ID, "Weekend")
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestShoppingToolsNeedScope(t *testing.T) {
	e := newEnv(t)
	has := func(names []string) int {
		n := 0
		for _, w := range append(slices.Clone(readTools), writeTools...) {
			if slices.Contains(names, w) {
				n++
			}
		}
		return n
	}
	if n := has(toolNames(t, e.connect(t, auth.ScopeRecipesRead))); n != 0 {
		t.Fatalf("recipes:read sees %d shopping tools", n)
	}
	got := toolNames(t, e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsRead))
	if has(got) != 2 || !slices.Contains(got, readTools[0]) || !slices.Contains(got, readTools[1]) {
		t.Fatalf("lists:read tools = %v", got)
	}
	if n := has(toolNames(t, e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsRead, auth.ScopeListsWrite))); n != len(readTools)+len(writeTools) {
		t.Fatalf("lists:read+write sees %d shopping tools, want %d", n, len(readTools)+len(writeTools))
	}
}

func TestGetShoppingListForeign(t *testing.T) {
	e := newEnv(t)
	other := e.member(t, "jana")
	l, err := e.lists.Create(t.Context(), other.ID, "Hers")
	if err != nil {
		t.Fatal(err)
	}
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsRead)
	res := call(t, cs, "get_shopping_list", map[string]any{"listId": l.ID})
	if !res.IsError || !strings.Contains(text(res), "not found") {
		t.Fatalf("isError=%v %q", res.IsError, text(res))
	}
	out := structured[struct {
		Lists       []shopping.Summary    `json:"lists"`
		Invitations []shopping.Invitation `json:"invitations"`
	}](t, call(t, cs, "list_shopping_lists", nil))
	if len(out.Lists) != 0 {
		t.Fatalf("lists = %+v", out.Lists)
	}
}

func TestAddRecipeDefaults(t *testing.T) {
	e := newEnv(t)
	r := e.seed(t, "Leek soup")
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	got := structured[shopping.List](t, call(t, cs, "add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "slug": r.Slug}))
	if len(got.Entries) != 1 || got.Entries[0].Servings != r.Servings || len(got.Items) != 1 || got.Items[0].Name != "Leek" {
		t.Fatalf("list = %+v", got)
	}
	res := call(t, cs, "add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "slug": r.Slug, "recipeId": r.ID})
	if !res.IsError || !strings.Contains(text(res), "exactly one") {
		t.Fatalf("both: %q", text(res))
	}
}

func TestAddRecipeToShoppingListWithoutIngredients(t *testing.T) {
	e := newEnv(t)
	r, err := e.svc.Create(t.Context(), e.owner.ID, recipe.Input{
		Title: "Sparse", Servings: 2, Tags: []string{},
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{}}},
		Steps:            []recipe.Step{},
	})
	if err != nil {
		t.Fatal(err)
	}
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	res := call(t, cs, "add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "recipeId": r.ID})
	if !res.IsError || !strings.Contains(text(res), "has no ingredients") {
		t.Fatalf("isError=%v %q", res.IsError, text(res))
	}
	if got, _ := e.lists.Get(t.Context(), e.owner.ID, l.ID); len(got.Entries) != 0 {
		t.Fatalf("list changed: %+v", got)
	}
}

func TestAddRecipeRejectsServings(t *testing.T) {
	e := newEnv(t)
	r := e.seed(t, "Leek soup")
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	for _, n := range []int{0, 100} {
		res := call(t, cs, "add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "recipeId": r.ID, "servings": n})
		if !res.IsError {
			t.Fatalf("servings %d accepted", n)
		}
	}
	if got, _ := e.lists.Get(t.Context(), e.owner.ID, l.ID); len(got.Entries) != 0 {
		t.Fatalf("list changed: %+v", got)
	}
}

func TestAddShoppingItemsParses(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	got := structured[shopping.List](t, call(t, cs, "add_shopping_items", map[string]any{"listId": l.ID, "items": []string{"2 l Milch", "Brot"}}))
	if len(got.Items) != 2 {
		t.Fatalf("items = %+v", got.Items)
	}
	m := got.Items[0]
	if m.Name != "Milch" || m.Quantity == nil || *m.Quantity != 2 || m.Unit == nil || *m.Unit != "l" {
		t.Fatalf("milk = %+v", m)
	}
	for _, items := range [][]string{{}, make([]string, 51)} {
		res := call(t, cs, "add_shopping_items", map[string]any{"listId": l.ID, "items": items})
		if !res.IsError || !strings.Contains(text(res), "nothing was added") {
			t.Fatalf("%d items: %q", len(items), text(res))
		}
	}
	res := call(t, cs, "add_shopping_items", map[string]any{"listId": l.ID, "items": []string{"Eier", " "}})
	if !res.IsError || !strings.Contains(text(res), "line 2") || !strings.Contains(text(res), "nothing was added") {
		t.Fatalf("blank line: %q", text(res))
	}
	if after, _ := e.lists.Get(t.Context(), e.owner.ID, l.ID); len(after.Items) != 2 {
		t.Fatalf("a failed call added items: %+v", after.Items)
	}
}

func TestCheckAndRemoveItems(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	l = structured[shopping.List](t, call(t, cs, "add_shopping_items", map[string]any{"listId": l.ID, "items": []string{"Milch", "Brot"}}))
	id := l.Items[0].ID
	l = structured[shopping.List](t, call(t, cs, "check_shopping_items", map[string]any{"listId": l.ID, "itemIds": []string{id}, "checked": true}))
	if !l.Items[0].Checked || l.DoneCount != 1 {
		t.Fatalf("after check = %+v", l)
	}
	l = structured[shopping.List](t, call(t, cs, "check_shopping_items", map[string]any{"listId": l.ID, "itemIds": []string{id}, "checked": false}))
	if l.Items[0].Checked {
		t.Fatal("still checked")
	}
	l = structured[shopping.List](t, call(t, cs, "remove_shopping_items", map[string]any{"listId": l.ID, "itemIds": []string{id}}))
	if len(l.Items) != 1 || l.Items[0].Name != "Brot" {
		t.Fatalf("after remove = %+v", l.Items)
	}
}

func TestToolChangePublishes(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	events, cancel := e.lists.Hub().Subscribe(l.ID)
	defer cancel()
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	call(t, cs, "add_shopping_items", map[string]any{"listId": l.ID, "items": []string{"Milch"}})
	select {
	case <-events:
	case <-time.After(time.Second):
		t.Fatal("no signal")
	}
}

func TestDeleteShoppingList(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsRead, auth.ScopeListsWrite)
	res := call(t, cs, "delete_shopping_list", map[string]any{"listId": l.ID})
	if res.IsError {
		t.Fatalf("delete refused: %q", text(res))
	}
	if _, err := e.lists.Get(t.Context(), e.owner.ID, l.ID); !errors.Is(err, shopping.ErrNotFound) {
		t.Fatalf("list still there: %v", err)
	}
	res = call(t, cs, "delete_shopping_list", map[string]any{"listId": l.ID})
	if !res.IsError || !strings.Contains(text(res), "shopping list not found") {
		t.Fatalf("second delete: isError=%v %q", res.IsError, text(res))
	}
}

// Only the creator may delete a list, and anyone else is told it does not
// exist, as get_shopping_list does for a list that is not theirs.
func TestDeleteShoppingListForeign(t *testing.T) {
	e := newEnv(t)
	l, err := e.lists.Create(t.Context(), e.member(t, "jana").ID, "Hers")
	if err != nil {
		t.Fatal(err)
	}
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	res := call(t, cs, "delete_shopping_list", map[string]any{"listId": l.ID})
	if !res.IsError || !strings.Contains(text(res), "shopping list not found") {
		t.Fatalf("isError=%v %q", res.IsError, text(res))
	}
	if _, err := e.lists.Get(t.Context(), l.CreatedBy, l.ID); err != nil {
		t.Fatalf("list gone after a refused delete: %v", err)
	}
}

func TestDeleteShoppingListAnnotations(t *testing.T) {
	e := newEnv(t)
	res, err := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite).ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(res.Tools, func(tl *mcp.Tool) bool { return tl.Name == "delete_shopping_list" })
	if i < 0 {
		t.Fatal("delete_shopping_list not listed")
	}
	a := res.Tools[i].Annotations
	if a == nil || a.DestructiveHint == nil || !*a.DestructiveHint {
		t.Error("delete_shopping_list lacks destructiveHint")
	}
	if a == nil || a.OpenWorldHint == nil || *a.OpenWorldHint {
		t.Error("delete_shopping_list: openWorldHint not explicitly false")
	}
}

func TestClearCheckedTool(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	l = structured[shopping.List](t, call(t, cs, "add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "slug": e.seed(t, "Leek soup").Slug}))
	l = structured[shopping.List](t, call(t, cs, "add_shopping_items", map[string]any{"listId": l.ID, "items": []string{"Brot"}}))
	var leek string
	for _, it := range l.Items {
		if it.Name == "Leek" {
			leek = it.ID
		}
	}
	call(t, cs, "check_shopping_items", map[string]any{"listId": l.ID, "itemIds": []string{leek}, "checked": true})
	l = structured[shopping.List](t, call(t, cs, "clear_checked_shopping_items", map[string]any{"listId": l.ID}))
	if len(l.Items) != 1 || l.Items[0].Name != "Brot" || len(l.Entries) != 0 {
		t.Fatalf("after clear = %+v / %+v", l.Items, l.Entries)
	}
}

func TestRemoveRecipeTool(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	cs := e.connect(t, auth.ScopeRecipesRead, auth.ScopeListsWrite)
	l = structured[shopping.List](t, call(t, cs, "add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "slug": e.seed(t, "Leek soup").Slug}))
	res := call(t, cs, "remove_recipe_from_shopping_list", map[string]any{"listId": l.ID, "entryId": "nope"})
	if !res.IsError || !strings.Contains(text(res), "recipe not on this shopping list") {
		t.Fatalf("wrong entry: isError=%v %q", res.IsError, text(res))
	}
	res = call(t, cs, "remove_recipe_from_shopping_list", map[string]any{"listId": "nope", "entryId": l.Entries[0].ID})
	if !res.IsError || !strings.Contains(text(res), "shopping list not found") {
		t.Fatalf("wrong list: isError=%v %q", res.IsError, text(res))
	}
	l = structured[shopping.List](t, call(t, cs, "remove_recipe_from_shopping_list", map[string]any{"listId": l.ID, "entryId": l.Entries[0].ID}))
	if len(l.Items) != 0 || len(l.Entries) != 0 {
		t.Fatalf("after remove = %+v / %+v", l.Items, l.Entries)
	}
}
