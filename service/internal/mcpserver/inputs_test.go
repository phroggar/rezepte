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
// $ref or $defs anywhere, and "null" in a type only inside create_recipe's and
// update_recipe's recipe document, where it means unset.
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
			walkSchema(t, tool, p, e, inRecipe || p == "/properties/recipe")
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
