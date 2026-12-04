package recipe_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
)

// wantLimit checks a 422 whose first error sits at location with code, and
// with limit unless that is negative.
func wantLimit(t *testing.T, rec *httptest.ResponseRecorder, location string, code problem.Code, limit float64) {
	t.Helper()
	var p problem.ErrorModel
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusUnprocessableEntity || len(p.Errors) == 0 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	e := p.Errors[0]
	if e.Location != location || e.Code != code || (limit < 0) != (e.Limit == nil) || (e.Limit != nil && *e.Limit != limit) {
		t.Fatalf("%s, want %s %s %v", rec.Body, location, code, limit)
	}
}

func TestInputLimits(t *testing.T) {
	h, _ := newRecipeHandlerWithConn(t)
	sam := loginCookie(t, h)
	post := func(in recipe.Input) *httptest.ResponseRecorder {
		return doReq(h, http.MethodPost, "/api/v1/recipes", mustMarshal(t, in), sam)
	}

	t.Run("blank title", func(t *testing.T) {
		in := loadFixtures(t)[0]
		in.Title = "   "
		wantLimit(t, post(in), "body.title", problem.Blank, -1)
	})
	t.Run("title blank after trimming", func(t *testing.T) {
		// Go's \S is ASCII only, so the schema lets these through.
		for _, title := range []string{"\u00a0", "\ufeff"} {
			in := loadFixtures(t)[0]
			in.Title = title
			wantLimit(t, post(in), "body.title", problem.Blank, -1)
		}
	})
	t.Run("ingredient name blank after trimming", func(t *testing.T) {
		in := loadFixtures(t)[0]
		in.IngredientGroups[0].Ingredients[1].Name = "\u3000"
		wantLimit(t, post(in), "body.ingredientGroups[0].ingredients[1].name", problem.Blank, -1)
	})
	t.Run("update refuses blank step text", func(t *testing.T) {
		created := post(loadFixtures(t)[0])
		var r recipe.Recipe
		if err := json.Unmarshal(created.Body.Bytes(), &r); err != nil {
			t.Fatal(err)
		}
		in := loadFixtures(t)[0]
		in.Steps[0].Text = "\u2003"
		rec := doReq(h, http.MethodPut, "/api/v1/recipes/"+r.ID, mustMarshal(t, in), sam)
		wantLimit(t, rec, "body.steps[0].text", problem.Blank, -1)
	})
	t.Run("title is stored trimmed", func(t *testing.T) {
		in := loadFixtures(t)[0]
		in.Title = "  Suppe "
		rec := post(in)
		var got recipe.Recipe
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusCreated || got.Title != "Suppe" {
			t.Fatalf("%d %q %v: %s", rec.Code, got.Title, err, rec.Body)
		}
	})
	t.Run("unit length", func(t *testing.T) {
		in := loadFixtures(t)[0]
		ok, tooLong := strings.Repeat("é", 30), strings.Repeat("é", 31)
		in.IngredientGroups[0].Ingredients[0].Unit = &ok
		if rec := post(in); rec.Code != http.StatusCreated {
			t.Fatalf("30 runes: %d %s", rec.Code, rec.Body)
		}
		in.IngredientGroups[0].Ingredients[0].Unit = &tooLong
		wantLimit(t, post(in), "body.ingredientGroups[0].ingredients[0].unit", problem.TooLong, 30)
	})
	t.Run("quantity maximum", func(t *testing.T) {
		in := loadFixtures(t)[0]
		ok, tooMuch := 100000.0, 100000.5
		in.IngredientGroups[0].Ingredients[0].Quantity = &ok
		if rec := post(in); rec.Code != http.StatusCreated {
			t.Fatalf("100000: %d %s", rec.Code, rec.Body)
		}
		in.IngredientGroups[0].Ingredients[0].Quantity = &tooMuch
		wantLimit(t, post(in), "body.ingredientGroups[0].ingredients[0].quantity", problem.AboveMax, 100000)
	})
	t.Run("author filter takes a 64 rune username", func(t *testing.T) {
		rec := doReq(h, http.MethodGet, "/api/v1/recipes?author="+strings.Repeat("a", 64), "", sam)
		if rec.Code != http.StatusOK {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
	})
	t.Run("comment body length", func(t *testing.T) {
		created := post(loadFixtures(t)[0])
		var r recipe.Recipe
		if err := json.Unmarshal(created.Body.Bytes(), &r); err != nil {
			t.Fatal(err)
		}
		rec := doReq(h, http.MethodPost, "/api/v1/recipes/"+r.ID+"/comments", mustMarshal(t, map[string]string{"body": strings.Repeat("é", 2001)}), sam)
		wantLimit(t, rec, "body.body", problem.TooLong, 2000)
	})
}
