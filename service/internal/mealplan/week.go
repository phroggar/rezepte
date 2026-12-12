package mealplan

import (
	"context"
	"fmt"
	"time"

	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

const (
	dayLayout = "2006-01-02"
	// maxSpan is how far apart the two ends of a range may be, in days.
	maxSpan = 62
)

// parseDay checks a YYYY-MM-DD day, which must name a real date.
func parseDay(s string) (time.Time, error) {
	d, err := time.Parse(dayLayout, s)
	if err != nil {
		return time.Time{}, invalid(problem.NotDate, "day must be a date as YYYY-MM-DD")
	}
	return d, nil
}

// checkDay validates an optional day; nil is the tray.
func checkDay(day *string) error {
	if day == nil {
		return nil
	}
	if _, err := parseDay(*day); err != nil {
		return shopping.InvalidAt("day", problem.NotDate, "day must be a date as YYYY-MM-DD")
	}
	return nil
}

// checkRange validates an inclusive range of at most maxSpan days, both
// ends counted, as the app's range picker counts them.
func checkRange(from, to string) error {
	f, err := parseDay(from)
	if err != nil {
		return err
	}
	t, err := parseDay(to)
	if err != nil {
		return err
	}
	if t.Before(f) {
		return invalid(problem.RangeReversed, "range must run forward")
	}
	if t.Sub(f) >= maxSpan*24*time.Hour {
		return shopping.LimitedAt("", problem.RangeTooLong, maxSpan, fmt.Sprintf("range must span at most %d days", maxSpan))
	}
	return nil
}

// week returns Monday and Sunday of the week now falls in, in now's zone.
func week(now time.Time) (from, to string) {
	mon := now.AddDate(0, 0, -((int(now.Weekday()) + 6) % 7))
	return mon.Format(dayLayout), mon.AddDate(0, 0, 6).Format(dayLayout)
}

type todayKey struct{}

// WithToday makes day (YYYY-MM-DD) the reader's today for the plan reads
// under ctx: the handlers take it from the client's today query, since the
// reader's date, not the server's, decides which days are past.
func WithToday(ctx context.Context, day string) context.Context {
	if day == "" {
		return ctx
	}
	return context.WithValue(ctx, todayKey{}, day)
}

// today is the reader's today set by WithToday, else today in the server's
// time zone (MCP and API callers that leave it out).
func (s *Service) today(ctx context.Context) string {
	if day, ok := ctx.Value(todayKey{}).(string); ok {
		return day
	}
	return s.now().Format(dayLayout)
}

// unlisted is the one rule behind Plan.Unlisted and WeekPlan.Unlisted: a
// recipe entry on none of the reader's lists, on the tray (day nil) or on
// today or later. A past day never counts; there is nothing left to shop for,
// and neither does a recipe without ingredients.
func unlisted(day, recipeID *string, hasIngredients bool, lists int, today string) bool {
	return recipeID != nil && hasIngredients && lists == 0 && (day == nil || *day >= today)
}
