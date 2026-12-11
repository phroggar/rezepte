package mcpserver

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/auth"
)

// allScopes is every scope a token can carry, so tools/list shows every tool.
var allScopes = []string{auth.ScopeRecipesRead, auth.ScopeRecipesWrite, auth.ScopeRecipesDelete,
	auth.ScopeListsRead, auth.ScopeListsWrite, auth.ScopePlanRead, auth.ScopePlanWrite}

// TestToolSchemasFollowTheRule walks every listed tool's input schema: no
// $ref or $defs anywhere, "null" in a type only inside create_recipe's and
// update_recipe's recipe document, where it means unset, and a description on
// every property outside that document.
func TestToolSchemasFollowTheRule(t *testing.T) {
	res, err := newEnv(t).connect(t, allScopes...).ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tl := range res.Tools {
		raw, err := json.Marshal(tl.InputSchema)
		if err != nil {
			t.Fatal(err)
		}
		var s map[string]any
		if err := json.Unmarshal(raw, &s); err != nil {
			t.Fatal(err)
		}
		walkSchema(t, tl.Name, "", s, false)
	}
}

func walkSchema(t *testing.T, tool, path string, v any, inRecipe bool) {
	t.Helper()
	switch n := v.(type) {
	case map[string]any:
		if props, ok := n["properties"].(map[string]any); ok && !inRecipe {
			for name, p := range props {
				if d, _ := p.(map[string]any)["description"].(string); d == "" {
					t.Errorf("%s %s/properties/%s: no description", tool, path, name)
				}
			}
		}
		for k, e := range n {
			p := path + "/" + k
			switch {
			case k == "$ref" || k == "$defs":
				t.Errorf("%s %s: schema holds %s", tool, p, k)
			case k == "type" && !inRecipe:
				if types, ok := e.([]any); ok && slices.Contains(types, any("null")) {
					t.Errorf("%s %s: offers null %v", tool, p, types)
				}
			}
			walkSchema(t, tool, p, e, inRecipe || (p == "/properties/recipe" && (tool == "create_recipe" || tool == "update_recipe")))
		}
	case []any:
		for _, e := range n {
			walkSchema(t, tool, path, e, inRecipe)
		}
	}
}

// TestInputsNameListedTools pins that every inputs entry belongs to a tool,
// so a renamed tool cannot leave its schema behind unused.
func TestInputsNameListedTools(t *testing.T) {
	names := toolNames(t, newEnv(t).connect(t, allScopes...))
	for name := range inputs {
		if !slices.Contains(names, name) {
			t.Errorf("inputs holds %q, which no tool is called", name)
		}
	}
}

// TestNullIsRefusedWhereOptional pins that leaving a field out is the only
// way to leave it unset.
func TestNullIsRefusedWhereOptional(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	cs := e.connect(t, allScopes...)
	for _, c := range []struct {
		tool  string
		args  map[string]any
		field string
	}{
		{"search_recipes", map[string]any{"tags": nil}, "tags"},
		{"add_to_meal_plan", map[string]any{"title": "Leftovers", "servings": nil}, "servings"},
		{"check_shopping_items", map[string]any{"listId": l.ID, "itemIds": nil, "checked": true}, "itemIds"},
	} {
		res := call(t, cs, c.tool, c.args)
		if !res.IsError || !strings.Contains(text(res), c.field) {
			t.Errorf("%s with %s null: want a refusal naming it, got %q", c.tool, c.field, text(res))
		}
	}
}

// TestBoundsAreRefusedBeforeTheHandler pins that a call outside a bound is
// refused naming the field, instead of succeeding without effect.
func TestBoundsAreRefusedBeforeTheHandler(t *testing.T) {
	e := newEnv(t)
	l := e.list(t)
	r := e.seed(t, "Soup")
	cs := e.connect(t, allScopes...)
	for _, c := range []struct {
		tool  string
		args  map[string]any
		field string
	}{
		{"check_shopping_items", map[string]any{"listId": l.ID, "itemIds": []string{}, "checked": true}, "itemIds"},
		{"remove_shopping_items", map[string]any{"listId": l.ID, "itemIds": []string{}}, "itemIds"},
		{"add_shopping_items", map[string]any{"listId": l.ID, "items": []string{}}, "items"},
		{"add_shopping_items", map[string]any{"listId": l.ID, "items": make([]string, 51)}, "items"},
		{"add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "recipeId": r.ID, "servings": 0}, "servings"},
		{"add_recipe_to_shopping_list", map[string]any{"listId": l.ID, "recipeId": r.ID, "ingredients": []any{}}, "ingredients"},
		{"add_to_meal_plan", map[string]any{"title": "Leftovers", "servings": 100}, "servings"},
		{"add_to_meal_plan", map[string]any{"title": "Leftovers", "day": "11.12.2026"}, "day"},
		{"get_meal_plan", map[string]any{"from": "2026-12-1"}, "from"},
		{"add_to_meal_plan", map[string]any{"title": "Leftovers", "day": ""}, "day"},
	} {
		res := call(t, cs, c.tool, c.args)
		if !res.IsError || !strings.Contains(text(res), c.field) {
			t.Errorf("%s %v: want a refusal naming %s, got %q", c.tool, c.args, c.field, text(res))
		}
	}
}

// TestTextBoundsStandInTheSchema pins the text limits the services enforce
// as maxLength, so a model sees them before it writes.
func TestTextBoundsStandInTheSchema(t *testing.T) {
	res, err := newEnv(t).connect(t, allScopes...).ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		field    string
		min, max int
	}{
		"add_comment":      {"body", 1, 2000},
		"add_to_meal_plan": {"title", 0, 120},
	}
	for _, tl := range res.Tools {
		w, ok := want[tl.Name]
		if !ok {
			continue
		}
		p := tl.InputSchema.(map[string]any)["properties"].(map[string]any)[w.field].(map[string]any)
		if p["maxLength"] != float64(w.max) || (w.min > 0 && p["minLength"] != float64(w.min)) {
			t.Errorf("%s.%s: minLength %v, maxLength %v; want %d, %d", tl.Name, w.field, p["minLength"], p["maxLength"], w.min, w.max)
		}
	}
}
