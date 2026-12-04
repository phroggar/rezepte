package mealplan

import (
	"context"
	"fmt"
	"slices"

	"github.com/s-frei/rezepte/service/internal/db/sqlc"
)

// planDatesDays is how far back a recipe's dates reach, as the calendar feed's.
const planDatesDays = 365

// RecipeDate is one dated entry of a recipe in a plan the reader can open.
type RecipeDate struct {
	EntryID  string  `json:"entryId"`
	PlanID   string  `json:"planId"`
	PlanName *string `json:"planName" nullable:"true"`
	Personal bool    `json:"personal"`
	Day      string  `json:"day"`
	// People are the plan's creator, then its accepted members.
	People []Person `json:"people" nullable:"false"`
}

// RecipeDates lists the reader's live dated entries of a recipe from a year
// before the reader's today (WithToday) on, by day, then plan name. A recipe
// that does not exist has none.
func (s *Service) RecipeDates(ctx context.Context, userID, recipeID string) ([]RecipeDate, error) {
	today, err := parseDay(s.today(ctx))
	if err != nil {
		return nil, err
	}
	from := today.AddDate(0, 0, -planDatesDays).Format(dayLayout)
	rows, err := s.q.ListRecipePlanDates(ctx, sqlc.ListRecipePlanDatesParams{RecipeID: &recipeID, FromDay: &from, UserID: userID})
	if err != nil {
		return nil, fmt.Errorf("list recipe plan dates: %w", err)
	}
	ids := make([]string, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.PlanID)
	}
	slices.Sort(ids)
	members, _, err := planMembers(ctx, s.q, slices.Compact(ids), false)
	if err != nil {
		return nil, err
	}
	out := make([]RecipeDate, 0, len(rows))
	for _, r := range rows {
		people := append([]Person{person(r.CreatedBy, r.OwnerName, r.OwnerColor, r.OwnerAvatarID)}, members[r.PlanID]...)
		out = append(out, RecipeDate{
			EntryID: r.ID, PlanID: r.PlanID, PlanName: r.PlanName, Personal: r.Personal == 1,
			Day: *r.Day, People: people,
		})
	}
	return out, nil
}

type (
	recipeDatesIn struct {
		RecipeID string `query:"recipeId" required:"true" doc:"The recipe whose dates to list"`
		Today    string `query:"today" format:"date" doc:"The reader's today (YYYY-MM-DD), from which the 365 days back count; left out, today in the server's time zone"`
	}
	// RecipeDatesBody is the response body of list-recipe-plan-dates.
	RecipeDatesBody struct {
		Dates []RecipeDate `json:"dates" nullable:"false"`
	}
	recipeDatesOut struct{ Body RecipeDatesBody }
)
