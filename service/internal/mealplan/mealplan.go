// Package mealplan stores meal plans: recipes and free texts on days of a
// week or on no day (the tray), shared like shopping lists.
package mealplan

import (
	"errors"
	"fmt"

	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// ErrNotFound is returned for a plan or entry that does not exist or is not
// visible to the caller; the two look the same on purpose.
var ErrNotFound = errors.New("meal plan not found")

// ErrInvalid is returned, wrapped with a field message, for input that fails
// validation. It is the shopping list's: a plan checks its fields as a list does.
var ErrInvalid = shopping.ErrInvalid

// ErrRecipeNotFound is returned when the recipe to plan does not exist.
var ErrRecipeNotFound = errors.New("recipe not found")

// ErrPersonal is returned, wrapped together with ErrInvalid, when the caller
// tries to share, rename or delete their personal plan.
var ErrPersonal = errors.New("personal plan")

// invalid is an ErrInvalid that names no field, with the code that says why.
func invalid(code problem.Code, msg string) error {
	return shopping.InvalidAt("", code, msg)
}

func personal() error {
	return fmt.Errorf("%w (%w)", invalid(problem.NotAllowed, "this plan is kept and never shared"), ErrPersonal)
}

// Person is someone shown on a plan, as on a list.
type Person = shopping.ListPerson

// Plan is a plan with its entries between From and To (inclusive) and on the
// tray.
type Plan struct {
	ID string `json:"id"`
	// Name is nil for the personal plan; the client words it.
	Name     *string `json:"name" nullable:"true"`
	Personal bool    `json:"personal"`
	// Revision counts the plan's changes; the live stream sends it too.
	Revision int64 `json:"revision"`
	// Owner is the creator. Members are the accepted people, oldest first;
	// Pending are invitees still waiting and is empty unless the caller is
	// the creator.
	Owner   Person   `json:"owner"`
	Members []Person `json:"members" nullable:"false"`
	Pending []Person `json:"pending" nullable:"false"`
	From    string   `json:"from"`
	To      string   `json:"to"`
	// Entries are the tray first, then by day and position.
	Entries []PlanEntry `json:"entries" nullable:"false"`
	// HasEntries says whether the plan holds an entry on any day or the
	// tray, also outside From and To.
	HasEntries bool `json:"hasEntries"`
	// Unlisted counts the recipe entries on no list the caller can access,
	// on the tray or on the reader's today or later (see unlisted).
	Unlisted int `json:"unlisted"`
	// Lists are the accessible lists the entries are on, most entries first.
	Lists []LinkedList `json:"lists" nullable:"false"`
}

// PlanEntry is a recipe or a free text on a day (YYYY-MM-DD) or on the tray (Day
// nil). RecipeID, RecipeSlug and Photo are nil for free text and once the
// recipe is deleted; Title stays. Servings is nil for free text.
type PlanEntry struct {
	ID         string  `json:"id"`
	Day        *string `json:"day" nullable:"true"`
	Position   int     `json:"position"`
	RecipeID   *string `json:"recipeId" nullable:"true"`
	RecipeSlug *string `json:"recipeSlug" nullable:"true"`
	Title      string  `json:"title"`
	Servings   *int    `json:"servings" nullable:"true"`
	// HasIngredients is false for free text and a recipe without ingredients,
	// which has nothing to shop for.
	HasIngredients bool `json:"hasIngredients"`
	// Photo is the recipe's cover image id; its pixel size and focus point
	// come with it, all null without a photo.
	Photo       *string                          `json:"photo" nullable:"true"`
	PhotoWidth  *int                             `json:"photoWidth" nullable:"true"`
	PhotoHeight *int                             `json:"photoHeight" nullable:"true"`
	PhotoFocus  recipe.OrNull[recipe.ImageFocus] `json:"photoFocus"`
	// CreatedBy is nil once the account of whoever added it is gone.
	CreatedBy recipe.OrNull[Person] `json:"createdBy"`
	// Lists are the lists the caller can access that the entry is on.
	Lists []LinkedList `json:"lists" nullable:"false"`
}

// LinkedList is a shopping list a plan entry is on; OpenCount counts the
// list's open rows as the list overview does. Entries, set only on a plan's
// own Lists, counts the plan's entries on the list. Cleared, set only on an
// entry's Lists, says the entry's block there has no items left: the list
// hides it, and putting the entry on that list again replaces it.
type LinkedList struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	OpenCount int    `json:"openCount"`
	Entries   int    `json:"entries,omitempty"`
	Cleared   bool   `json:"cleared,omitempty"`
}

// PlanSummary is a plan as the picker shows it.
type PlanSummary struct {
	ID        string   `json:"id"`
	Name      *string  `json:"name" nullable:"true"`
	Personal  bool     `json:"personal"`
	Owner     Person   `json:"owner"`
	Members   []Person `json:"members" nullable:"false"`
	UpdatedAt string   `json:"updatedAt"`
}

// WeekPlan is a plan as the plans page shows it: its summary with the
// entries on the days of a span, usually this week.
type WeekPlan struct {
	PlanSummary
	// Entries are the span's entries on a day, by day and position; the
	// tray is left out.
	Entries []WeekEntry `json:"entries" nullable:"false"`
	// Unlisted counts the recipe entries of the span from the reader's today
	// on and the tray on no list the caller can access, as Plan.Unlisted.
	Unlisted int `json:"unlisted"`
	// Lists are as Plan.Lists for the same span: the accessible lists its
	// entries and the tray are on, most entries first.
	Lists []LinkedList `json:"lists" nullable:"false"`
	// Tray counts the entries on the tray.
	Tray int `json:"tray"`
	// Later counts the entries on a day after the span.
	Later int `json:"later"`
	// Next is the first entry on a day after the span, by day and position;
	// absent when none.
	Next *WeekEntry `json:"next,omitempty"`
	// Pending are invitees still waiting and is empty unless the caller is
	// the creator, as Plan.Pending.
	Pending []Person `json:"pending" nullable:"false"`
}

// WeekEntry is a plan entry on the plans page. Kind is "recipe" or "text"; a
// recipe whose recipe is gone keeps its kind with RecipeID and Photo nil.
type WeekEntry struct {
	ID       string  `json:"id"`
	Day      string  `json:"day"`
	Kind     string  `json:"kind" enum:"recipe,text"`
	RecipeID *string `json:"recipeId" nullable:"true"`
	Title    string  `json:"title"`
	// Photo is the recipe's cover image id; its pixel size and focus point
	// come with it, all null without a photo.
	Photo       *string                          `json:"photo" nullable:"true"`
	PhotoWidth  *int                             `json:"photoWidth" nullable:"true"`
	PhotoHeight *int                             `json:"photoHeight" nullable:"true"`
	PhotoFocus  recipe.OrNull[recipe.ImageFocus] `json:"photoFocus"`
}

// PlanInvitation is a plan the caller was invited to and has not accepted yet.
type PlanInvitation struct {
	PlanID  string  `json:"planId"`
	Name    *string `json:"name" nullable:"true"`
	Inviter Person  `json:"inviter"`
}

// AddEntry is what Add plans: exactly one of RecipeID and Title. A recipe
// entry copies the recipe's title and starts at Servings, else the recipe's
// own; a free text has no servings. Day nil is the tray.
type AddEntry struct {
	Day      *string `json:"day,omitempty"`
	RecipeID *string `json:"recipeId,omitempty"`
	Title    *string `json:"title,omitempty"`
	Servings *int    `json:"servings,omitempty"`
}

func negativePosition() error {
	return shopping.LimitedAt("position", problem.BelowMin, 0, "position must not be negative")
}
