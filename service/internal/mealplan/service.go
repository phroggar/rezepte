package mealplan

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"slices"
	"time"
	"uuid"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// purgeAfter is how long a removed entry stays restorable.
const purgeAfter = 24 * time.Hour

// Service stores meal plans. A plan is visible and changeable by its creator
// and its accepted members, and only the creator can delete it; any other
// caller gets ErrNotFound. Everyone has one personal plan, made on first use,
// that cannot be shared, renamed or deleted.
type Service struct {
	conn  *sql.DB
	q     *sqlc.Queries
	now   func() time.Time
	hub   *shopping.Hub
	lists *shopping.Service
	inv   InviteNotifier
}

// InviteNotifier hears of every new invitation, after it was stored; not of
// ones that already existed.
type InviteNotifier interface {
	PlanInvited(ctx context.Context, planID, inviterID, inviteeID string)
}

// SetInviteNotifier hands every new invitation to n; nil (the default) is off.
func (s *Service) SetInviteNotifier(n InviteNotifier) { s.inv = n }

// NewService returns a Service backed by conn; lists is the shopping lists'
// service the plan puts recipes on.
func NewService(conn *sql.DB, lists *shopping.Service) *Service {
	return &Service{conn: conn, q: sqlc.New(conn), now: time.Now, hub: shopping.NewHub(), lists: lists}
}

// SetClock overrides the time source. Intended for tests.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// Hub is where every committed change is published for the open event
// streams, keyed by plan id; main closes it on shutdown.
func (s *Service) Hub() *shopping.Hub { return s.hub }

// Week is Monday and Sunday of the current week.
func (s *Service) Week() (from, to string) { return week(s.now()) }

func (s *Service) stamp() string { return db.FormatTime(s.now()) }

func newID() string { return uuid.NewV7().String() }

func person(id, name, color string, avatar *string) Person {
	return Person{ID: id, DisplayName: name, Color: color, AvatarID: avatar}
}

// CountsByCreator returns how many plans each person made, without their
// personal plan.
func (s *Service) CountsByCreator(ctx context.Context) (map[string]int, error) {
	rows, err := s.q.CountMealPlansByCreator(ctx)
	if err != nil {
		return nil, fmt.Errorf("count meal plans: %w", err)
	}
	out := make(map[string]int, len(rows))
	for _, r := range rows {
		out[r.CreatedBy] = int(r.Plans)
	}
	return out, nil
}

// Plans returns the caller's plans, the personal one first (made here on
// first use), then the most recently changed, and their pending invitations.
func (s *Service) Plans(ctx context.Context, userID string) ([]PlanSummary, []PlanInvitation, error) {
	plans, _, invitations, err := s.plans(ctx, userID)
	return plans, invitations, err
}

// plans is Plans plus the pending invitees by plan id, of the plans the
// caller created only.
func (s *Service) plans(ctx context.Context, userID string) ([]PlanSummary, map[string][]Person, []PlanInvitation, error) {
	if err := s.q.InsertPersonalMealPlan(ctx, sqlc.InsertPersonalMealPlanParams{ID: newID(), UserID: userID, Now: s.stamp()}); err != nil {
		return nil, nil, nil, fmt.Errorf("insert personal meal plan: %w", err)
	}
	rows, err := s.q.ListMealPlans(ctx, userID)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("list meal plans: %w", err)
	}
	ids := make([]string, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	members, pending, err := planMembers(ctx, s.q, ids, true)
	if err != nil {
		return nil, nil, nil, err
	}
	plans := make([]PlanSummary, 0, len(rows))
	for _, r := range rows {
		if r.CreatedBy != userID {
			pending[r.ID] = []Person{}
		}
		plans = append(plans, PlanSummary{
			ID: r.ID, Name: r.Name, Personal: r.Personal == 1, UpdatedAt: r.UpdatedAt,
			Owner: person(r.CreatedBy, r.OwnerName, r.OwnerColor, r.OwnerAvatarID), Members: members[r.ID],
		})
	}
	inv, err := s.q.ListMealPlanInvitations(ctx, userID)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("list meal plan invitations: %w", err)
	}
	invitations := make([]PlanInvitation, 0, len(inv))
	for _, r := range inv {
		invitations = append(invitations, PlanInvitation{PlanID: r.ID, Name: r.Name, Inviter: person(r.CreatedBy, r.OwnerName, r.OwnerColor, r.OwnerAvatarID)})
	}
	return plans, pending, invitations, nil
}

// Create makes an empty shared plan and returns it for the current week.
func (s *Service) Create(ctx context.Context, userID, name string) (Plan, error) {
	name, err := shopping.Clean("name", name, 80)
	if err != nil {
		return Plan{}, err
	}
	id, now := newID(), s.stamp()
	if err := s.q.InsertMealPlan(ctx, sqlc.InsertMealPlanParams{ID: id, Name: &name, CreatedBy: userID, CreatedAt: now, UpdatedAt: now, UpdatedBy: &userID}); err != nil {
		return Plan{}, fmt.Errorf("insert meal plan: %w", err)
	}
	from, to := week(s.now())
	return s.Get(ctx, userID, id, from, to)
}

// Rename changes a shared plan's name and returns it for the current week.
func (s *Service) Rename(ctx context.Context, userID, id, name string) (Plan, error) {
	name, err := shopping.Clean("name", name, 80)
	if err != nil {
		return Plan{}, err
	}
	from, to := week(s.now())
	return s.mutate(ctx, userID, id, from, to, func(q *sqlc.Queries) error {
		n, err := q.RenameMealPlan(ctx, sqlc.RenameMealPlanParams{Name: &name, ID: id})
		if err != nil {
			return fmt.Errorf("rename meal plan: %w", err)
		}
		if n == 0 {
			return personal()
		}
		return nil
	})
}

// Delete removes a shared plan with everything on it, its blocks on every
// list too; only its creator can.
func (s *Service) Delete(ctx context.Context, userID, id string) error {
	var lists []string
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		ids, err := q.ListMealPlanEntryIDs(ctx, id)
		if err != nil {
			return fmt.Errorf("list meal plan entries: %w", err)
		}
		if lists, err = shopping.FollowPlan(ctx, q, ids, nil); err != nil {
			return err
		}
		n, err := q.DeleteMealPlan(ctx, sqlc.DeleteMealPlanParams{ID: id, CreatedBy: userID})
		if err != nil {
			return fmt.Errorf("delete meal plan: %w", err)
		}
		if n == 0 {
			return ErrNotFound
		}
		return nil
	})
	if errors.Is(err, ErrNotFound) {
		p, err := s.q.GetMealPlanCreator(ctx, id)
		if err == nil && p.CreatedBy == userID && p.Personal == 1 {
			return personal()
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("get meal plan creator: %w", err)
		}
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	s.hub.Publish(id)
	s.lists.Hub().Publish(lists...)
	return nil
}

// Get loads a plan with its entries from from to to (inclusive, YYYY-MM-DD,
// at most 62 days apart) and on the tray.
func (s *Service) Get(ctx context.Context, userID, id, from, to string) (Plan, error) {
	if err := checkRange(from, to); err != nil {
		return Plan{}, err
	}
	return get(ctx, s.q, userID, id, from, to, s.today(ctx))
}

func get(ctx context.Context, q *sqlc.Queries, userID, id, from, to, today string) (Plan, error) {
	row, err := q.GetMealPlan(ctx, sqlc.GetMealPlanParams{ID: id, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return Plan{}, ErrNotFound
	}
	if err != nil {
		return Plan{}, fmt.Errorf("get meal plan: %w", err)
	}
	p := Plan{
		ID: row.ID, Name: row.Name, Personal: row.Personal == 1, Revision: row.Revision, From: from, To: to,
		Owner: person(row.CreatedBy, row.OwnerName, row.OwnerColor, row.OwnerAvatarID), Entries: []PlanEntry{},
	}
	members, pending, err := planMembers(ctx, q, []string{id}, userID == row.CreatedBy)
	if err != nil {
		return Plan{}, err
	}
	p.Members, p.Pending = members[id], pending[id]

	links, err := q.ListMealPlanEntryLists(ctx, sqlc.ListMealPlanEntryListsParams{PlanID: id, UserID: userID})
	if err != nil {
		return Plan{}, fmt.Errorf("list meal plan entry lists: %w", err)
	}
	byEntry := map[string][]LinkedList{}
	for _, l := range links {
		if l.PlanEntryID != nil {
			byEntry[*l.PlanEntryID] = append(byEntry[*l.PlanEntryID], LinkedList{ID: l.ListID, Name: l.ListName, OpenCount: int(l.OpenCount), Cleared: !l.HasItems})
		}
	}

	rows, err := q.ListMealPlanEntries(ctx, sqlc.ListMealPlanEntriesParams{PlanID: id, FromDay: &from, ToDay: &to})
	if err != nil {
		return Plan{}, fmt.Errorf("list meal plan entries: %w", err)
	}
	var perEntry [][]LinkedList
	for _, r := range rows {
		e := PlanEntry{
			ID: r.ID, Day: r.Day, Position: int(r.Position), RecipeID: r.RecipeID, RecipeSlug: r.RecipeSlug,
			Title: r.Title, HasIngredients: r.HasIngredients, Photo: r.CoverImageID, Lists: byEntry[r.ID],
			PhotoWidth: db.Conv[int](r.PhotoWidth), PhotoHeight: db.Conv[int](r.PhotoHeight), PhotoFocus: recipe.FocusOf(r.PhotoFocusX, r.PhotoFocusY),
		}
		if e.Lists == nil {
			e.Lists = []LinkedList{}
		}
		if r.Servings != nil {
			n := int(*r.Servings)
			e.Servings = &n
		}
		if r.CreatedBy != nil && r.CreatorName != nil {
			c := person(*r.CreatedBy, *r.CreatorName, *r.CreatorColor, r.CreatorAvatarID)
			e.CreatedBy.V = &c
		}
		if unlisted(e.Day, e.RecipeID, r.HasIngredients, len(e.Lists), today) {
			p.Unlisted++
		}
		perEntry = append(perEntry, e.Lists)
		p.Entries = append(p.Entries, e)
	}
	p.Lists = rankLists(perEntry)
	p.HasEntries = len(p.Entries) > 0
	if !p.HasEntries {
		has, err := q.MealPlanHasEntries(ctx, id)
		if err != nil {
			return Plan{}, fmt.Errorf("meal plan has entries: %w", err)
		}
		p.HasEntries = has
	}
	return p, nil
}

// rankLists returns the distinct lists the entries are on, each with the
// number of entries on it, the one with the most first, ties in the order
// they first appear (the client breaks them by name in the reader's locale).
func rankLists(perEntry [][]LinkedList) []LinkedList {
	type tally struct {
		list    LinkedList
		entries int
	}
	var lists []*tally
	seen := map[string]*tally{}
	for _, ls := range perEntry {
		for _, l := range ls {
			if seen[l.ID] == nil {
				seen[l.ID] = &tally{list: l}
				lists = append(lists, seen[l.ID])
			}
			seen[l.ID].entries++
		}
	}
	slices.SortStableFunc(lists, func(a, b *tally) int { return cmp.Compare(b.entries, a.entries) })
	out := make([]LinkedList, 0, len(lists))
	for _, l := range lists {
		l.list.Entries = l.entries
		out = append(out, l.list)
	}
	return out
}

// PlansWeek returns the caller's plans as Plans orders them, each with its
// entries from from to to (inclusive, at most 62 days apart) and the lists
// those and the tray are on, and the pending invitations: the plans page in
// three queries more than Plans, however many plans there are; and how
// many entries come after the span, and the first of them.
func (s *Service) PlansWeek(ctx context.Context, userID, from, to string) ([]WeekPlan, []PlanInvitation, error) {
	if err := checkRange(from, to); err != nil {
		return nil, nil, err
	}
	plans, pending, invitations, err := s.plans(ctx, userID)
	if err != nil {
		return nil, nil, err
	}
	entries, err := s.q.ListMealPlanWeekEntries(ctx, sqlc.ListMealPlanWeekEntriesParams{UserID: userID, FromDay: &from, ToDay: &to})
	if err != nil {
		return nil, nil, fmt.Errorf("list meal plan week entries: %w", err)
	}
	links, err := s.q.ListMealPlanWeekEntryLists(ctx, sqlc.ListMealPlanWeekEntryListsParams{UserID: userID, FromDay: &from, ToDay: &to})
	if err != nil {
		return nil, nil, fmt.Errorf("list meal plan week entry lists: %w", err)
	}
	// ponytail: reads every later entry to count them and take the first; a
	// COUNT plus the first row per plan in SQL if plans grow long futures.
	later, err := s.q.ListMealPlanLaterEntries(ctx, sqlc.ListMealPlanLaterEntriesParams{UserID: userID, ToDay: &to})
	if err != nil {
		return nil, nil, fmt.Errorf("list meal plan later entries: %w", err)
	}
	byEntry := map[string][]LinkedList{}
	for _, l := range links {
		if l.PlanEntryID != nil {
			byEntry[*l.PlanEntryID] = append(byEntry[*l.PlanEntryID], LinkedList{ID: l.ListID, Name: l.ListName, OpenCount: int(l.OpenCount), Cleared: !l.HasItems})
		}
	}
	today := s.today(ctx)
	byPlan := map[string]*WeekPlan{}
	out := make([]WeekPlan, len(plans))
	for i, p := range plans {
		out[i] = WeekPlan{PlanSummary: p, Entries: []WeekEntry{}, Pending: pending[p.ID]}
		byPlan[p.ID] = &out[i]
	}
	perEntry := map[string][][]LinkedList{}
	for _, r := range entries {
		w := byPlan[r.PlanID]
		if w == nil { // made between the two reads
			continue
		}
		perEntry[r.PlanID] = append(perEntry[r.PlanID], byEntry[r.ID])
		if unlisted(r.Day, r.RecipeID, r.HasIngredients, len(byEntry[r.ID]), today) {
			w.Unlisted++
		}
		if r.Day == nil {
			w.Tray++
			continue
		}
		w.Entries = append(w.Entries, WeekEntry{
			ID: r.ID, Day: *r.Day, Kind: entryKind(r.Servings), RecipeID: r.RecipeID, Title: r.Title, Photo: r.CoverImageID,
			PhotoWidth: db.Conv[int](r.PhotoWidth), PhotoHeight: db.Conv[int](r.PhotoHeight), PhotoFocus: recipe.FocusOf(r.PhotoFocusX, r.PhotoFocusY),
		})
	}
	for _, r := range later {
		w := byPlan[r.PlanID]
		if w == nil || r.Day == nil {
			continue
		}
		w.Later++
		if w.Next == nil {
			w.Next = &WeekEntry{
				ID: r.ID, Day: *r.Day, Kind: entryKind(r.Servings), RecipeID: r.RecipeID, Title: r.Title, Photo: r.CoverImageID,
				PhotoWidth: db.Conv[int](r.PhotoWidth), PhotoHeight: db.Conv[int](r.PhotoHeight), PhotoFocus: recipe.FocusOf(r.PhotoFocusX, r.PhotoFocusY),
			}
		}
	}
	for i := range out {
		out[i].Lists = rankLists(perEntry[out[i].ID])
	}
	return out, invitations, nil
}

// entryKind is a WeekEntry's kind: a recipe has servings, a free text none.
func entryKind(servings *int64) string {
	if servings != nil {
		return "recipe"
	}
	return "text"
}

// planMembers returns the accepted members of the plans by plan id, and the
// pending invitees when withPending is set. Absent plans map to empty slices.
func planMembers(ctx context.Context, q *sqlc.Queries, planIDs []string, withPending bool) (members, pending map[string][]Person, err error) {
	members, pending = map[string][]Person{}, map[string][]Person{}
	for _, id := range planIDs {
		members[id], pending[id] = []Person{}, []Person{}
	}
	if len(planIDs) == 0 {
		return members, pending, nil
	}
	rows, err := q.ListMealPlanMembers(ctx, planIDs)
	if err != nil {
		return nil, nil, fmt.Errorf("list meal plan members: %w", err)
	}
	for _, r := range rows {
		p := person(r.UserID, r.DisplayName, r.Color, r.AvatarID)
		if r.AcceptedAt != nil {
			members[r.PlanID] = append(members[r.PlanID], p)
		} else if withPending {
			pending[r.PlanID] = append(pending[r.PlanID], p)
		}
	}
	return members, pending, nil
}

// mutate runs fn in a transaction after touching the plan (which proves the
// caller has access), then returns the plan as it is afterwards and, once
// committed, tells the hub.
func (s *Service) mutate(ctx context.Context, userID, planID, from, to string, fn func(q *sqlc.Queries) error) (Plan, error) {
	if err := checkRange(from, to); err != nil {
		return Plan{}, err
	}
	var p Plan
	err := db.Tx(ctx, s.conn, func(q *sqlc.Queries) error {
		n, err := q.TouchMealPlan(ctx, sqlc.TouchMealPlanParams{UpdatedAt: s.stamp(), ID: planID, UserID: &userID})
		if err != nil {
			return fmt.Errorf("touch meal plan: %w", err)
		}
		if n == 0 {
			return ErrNotFound
		}
		if err := fn(q); err != nil {
			return err
		}
		p, err = get(ctx, q, userID, planID, from, to, s.today(ctx))
		return err
	})
	if err != nil {
		return Plan{}, err
	}
	s.hub.Publish(planID)
	return p, nil
}

// Add plans a recipe or a free text at the end of its day.
func (s *Service) Add(ctx context.Context, userID, planID, from, to string, in AddEntry) (Plan, error) {
	if (in.RecipeID == nil) == (in.Title == nil) {
		return Plan{}, shopping.InvalidAt("title", problem.NeedsExactlyOne, "give either a recipe or a title")
	}
	if err := checkDay(in.Day); err != nil {
		return Plan{}, err
	}
	var title string
	if in.Title != nil {
		if in.Servings != nil {
			return Plan{}, shopping.InvalidAt("servings", problem.NotAllowed, "a free text has no servings")
		}
		var err error
		if title, err = shopping.Clean("title", *in.Title, 120); err != nil {
			return Plan{}, err
		}
	} else if in.Servings != nil {
		if err := shopping.CheckServings(*in.Servings); err != nil {
			return Plan{}, err
		}
	}
	return s.mutate(ctx, userID, planID, from, to, func(q *sqlc.Queries) error {
		var servings *int64
		if in.RecipeID != nil {
			rec, err := q.GetRecipe(ctx, *in.RecipeID)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrRecipeNotFound
			}
			if err != nil {
				return fmt.Errorf("get recipe: %w", err)
			}
			title, servings = rec.Title, &rec.Servings
			if in.Servings != nil {
				n := int64(*in.Servings)
				servings = &n
			}
		}
		pos, err := q.NextMealPlanEntryPosition(ctx, sqlc.NextMealPlanEntryPositionParams{PlanID: planID, Day: in.Day})
		if err != nil {
			return fmt.Errorf("next meal plan entry position: %w", err)
		}
		if err := q.InsertMealPlanEntry(ctx, sqlc.InsertMealPlanEntryParams{
			ID: newID(), PlanID: planID, Day: in.Day, Position: pos, RecipeID: in.RecipeID,
			Title: title, Servings: servings, CreatedBy: &userID, CreatedAt: s.stamp(),
		}); err != nil {
			return fmt.Errorf("insert meal plan entry: %w", err)
		}
		return nil
	})
}

// EntryChange is one update of an entry: its servings, a move, or both.
// Moved moves it to Day (nil: the tray); a Position without Moved keeps its
// day. A move without a Position puts it last.
type EntryChange struct {
	Moved    bool
	Day      *string
	Position *int
	Servings *int
}

// Update applies c in one transaction: servings first, so a refused change
// leaves the entry where it was, after the move's own checks. Nothing to
// change reads the plan. The lists the entry is on follow its servings and
// show its day, so they are bumped and told once.
func (s *Service) Update(ctx context.Context, userID, planID, entryID, from, to string, c EntryChange) (Plan, error) {
	if err := checkDay(c.Day); err != nil {
		return Plan{}, err
	}
	if c.Position != nil && *c.Position < 0 {
		return Plan{}, negativePosition()
	}
	if c.Servings != nil {
		if err := shopping.CheckServings(*c.Servings); err != nil {
			return Plan{}, err
		}
	}
	moves := c.Moved || c.Position != nil
	if c.Servings == nil && !moves {
		return s.Get(ctx, userID, planID, from, to)
	}
	var lists []string
	p, err := s.mutate(ctx, userID, planID, from, to, func(q *sqlc.Queries) error {
		if c.Servings != nil {
			n := int64(*c.Servings)
			rows, err := q.SetMealPlanEntryServings(ctx, sqlc.SetMealPlanEntryServingsParams{Servings: &n, ID: entryID, PlanID: planID})
			if err != nil {
				return fmt.Errorf("set meal plan entry servings: %w", err)
			}
			if rows == 0 {
				return ErrNotFound
			}
		}
		if moves {
			if err := move(ctx, q, planID, entryID, c); err != nil {
				return err
			}
		}
		var err error
		lists, err = shopping.FollowPlan(ctx, q, []string{entryID}, c.Servings)
		return err
	})
	return s.followed(p, err, lists)
}

// move puts an entry on c.Day (nil: the tray; without c.Moved its own day)
// at c.Position (none: last), clamped to the end of that day, and renumbers
// the day it leaves and the day it enters.
func move(ctx context.Context, q *sqlc.Queries, planID, entryID string, c EntryChange) error {
	e, err := liveEntry(ctx, q, planID, entryID)
	if err != nil {
		return err
	}
	day := c.Day
	if !c.Moved {
		day = e.Day
	}
	position := math.MaxInt32
	if c.Position != nil {
		position = *c.Position
	}
	if !sameDay(e.Day, day) {
		if err := insertAt(ctx, q, planID, e.Day, entryID, -1); err != nil {
			return err
		}
	}
	return insertAt(ctx, q, planID, day, entryID, position)
}

// Move is Update with only a move to day (nil: the tray) at position.
func (s *Service) Move(ctx context.Context, userID, planID, entryID, from, to string, day *string, position int) (Plan, error) {
	return s.Update(ctx, userID, planID, entryID, from, to, EntryChange{Moved: true, Day: day, Position: &position})
}

func sameDay(a, b *string) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// insertAt renumbers the live entries of day to 0..n-1 with entryID at
// position (clamped to the end), or left out when position is negative.
func insertAt(ctx context.Context, q *sqlc.Queries, planID string, day *string, entryID string, position int) error {
	ids, err := q.ListMealPlanDayEntryIDs(ctx, sqlc.ListMealPlanDayEntryIDsParams{PlanID: planID, Day: day})
	if err != nil {
		return fmt.Errorf("list meal plan day entries: %w", err)
	}
	ids = slices.DeleteFunc(ids, func(id string) bool { return id == entryID })
	if position >= 0 {
		ids = slices.Insert(ids, min(position, len(ids)), entryID)
	}
	for i, id := range ids {
		if err := q.PlaceMealPlanEntry(ctx, sqlc.PlaceMealPlanEntryParams{Day: day, Position: int64(i), ID: id, PlanID: planID}); err != nil {
			return fmt.Errorf("place meal plan entry: %w", err)
		}
	}
	return nil
}

// SetServings is Update with only servings; a free text has none and
// reports ErrNotFound.
func (s *Service) SetServings(ctx context.Context, userID, planID, entryID, from, to string, servings int) (Plan, error) {
	return s.Update(ctx, userID, planID, entryID, from, to, EntryChange{Servings: &servings})
}

// followed tells the open streams of the lists a committed plan change
// reached; err is the change's, and nothing is told when it failed.
func (s *Service) followed(p Plan, err error, lists []string) (Plan, error) {
	if err != nil {
		return Plan{}, err
	}
	s.lists.Hub().Publish(lists...)
	return p, nil
}

// Remove takes an entry off the plan; it keeps its position and stays
// restorable for purgeAfter, and every Remove purges the plan's older
// removals. Its blocks on lists hide until Restore or the purge drops them.
func (s *Service) Remove(ctx context.Context, userID, planID, entryID, from, to string) (Plan, error) {
	var lists []string
	p, err := s.mutate(ctx, userID, planID, from, to, func(q *sqlc.Queries) error {
		now := s.now()
		stamp, cutoff := db.FormatTime(now), db.FormatTime(now.Add(-purgeAfter))
		e, err := liveEntry(ctx, q, planID, entryID)
		if err != nil {
			return err
		}
		if _, err := q.RemoveMealPlanEntry(ctx, sqlc.RemoveMealPlanEntryParams{RemovedAt: &stamp, ID: entryID, PlanID: planID}); err != nil {
			return fmt.Errorf("remove meal plan entry: %w", err)
		}
		if err := insertAt(ctx, q, planID, e.Day, entryID, -1); err != nil {
			return err
		}
		purged, err := q.ListRemovedMealPlanEntryIDs(ctx, sqlc.ListRemovedMealPlanEntryIDsParams{PlanID: planID, Cutoff: &cutoff})
		if err != nil {
			return fmt.Errorf("list removed meal plan entries: %w", err)
		}
		if lists, err = shopping.FollowPlan(ctx, q, append(purged, entryID), nil); err != nil {
			return err
		}
		if err := q.PurgeRemovedMealPlanEntries(ctx, sqlc.PurgeRemovedMealPlanEntriesParams{PlanID: planID, Cutoff: &cutoff}); err != nil {
			return fmt.Errorf("purge removed meal plan entries: %w", err)
		}
		return nil
	})
	return s.followed(p, err, lists)
}

// Restore brings a removed entry back at the position it had, and its blocks
// on lists with their ticks.
func (s *Service) Restore(ctx context.Context, userID, planID, entryID, from, to string) (Plan, error) {
	var lists []string
	p, err := s.mutate(ctx, userID, planID, from, to, func(q *sqlc.Queries) error {
		e, err := q.GetMealPlanEntry(ctx, sqlc.GetMealPlanEntryParams{ID: entryID, PlanID: planID})
		if errors.Is(err, sql.ErrNoRows) || err == nil && e.RemovedAt == nil {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("get meal plan entry: %w", err)
		}
		if _, err := q.RestoreMealPlanEntry(ctx, sqlc.RestoreMealPlanEntryParams{ID: entryID, PlanID: planID}); err != nil {
			return fmt.Errorf("restore meal plan entry: %w", err)
		}
		if lists, err = shopping.FollowPlan(ctx, q, []string{entryID}, nil); err != nil {
			return err
		}
		return insertAt(ctx, q, planID, e.Day, entryID, int(e.Position))
	})
	return s.followed(p, err, lists)
}

// liveEntry loads an entry of the plan that is not removed.
func liveEntry(ctx context.Context, q *sqlc.Queries, planID, entryID string) (sqlc.GetMealPlanEntryRow, error) {
	e, err := q.GetMealPlanEntry(ctx, sqlc.GetMealPlanEntryParams{ID: entryID, PlanID: planID})
	if errors.Is(err, sql.ErrNoRows) || err == nil && e.RemovedAt != nil {
		return e, ErrNotFound
	}
	if err != nil {
		return e, fmt.Errorf("get meal plan entry: %w", err)
	}
	return e, nil
}

// changed bumps the revision of a plan whose change did not touch its row
// (members), then tells its open streams.
func (s *Service) changed(ctx context.Context, planID string) error {
	if err := s.q.BumpMealPlanRevision(ctx, planID); err != nil {
		return fmt.Errorf("bump meal plan revision: %w", err)
	}
	s.hub.Publish(planID)
	return nil
}

// thisWeek returns the plan as it is for the current week.
func (s *Service) thisWeek(ctx context.Context, userID, planID string) (Plan, error) {
	from, to := week(s.now())
	return s.Get(ctx, userID, planID, from, to)
}

// ownPlan reports ErrNotFound unless the caller created the plan, and
// ErrPersonal when it is their personal one, which is never shared.
func (s *Service) ownPlan(ctx context.Context, userID, planID string) error {
	row, err := s.q.GetMealPlanCreator(ctx, planID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && row.CreatedBy != userID {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("get meal plan creator: %w", err)
	}
	if row.Personal == 1 {
		return personal()
	}
	return nil
}

// Invite asks a person to share a plan; only the creator can. An existing
// row, pending or accepted, stays as it is and nobody is notified again.
func (s *Service) Invite(ctx context.Context, userID, planID, inviteeID string) (Plan, error) {
	if err := s.ownPlan(ctx, userID, planID); err != nil {
		return Plan{}, err
	}
	if inviteeID == userID {
		return Plan{}, invalid(problem.NotAllowed, "you cannot invite yourself")
	}
	if _, err := s.q.GetUserByID(ctx, inviteeID); errors.Is(err, sql.ErrNoRows) {
		return Plan{}, invalid(problem.NotFound, "no such person")
	} else if err != nil {
		return Plan{}, fmt.Errorf("get invitee: %w", err)
	}
	n, err := s.q.InsertMealPlanMember(ctx, sqlc.InsertMealPlanMemberParams{PlanID: planID, UserID: inviteeID, InvitedAt: s.stamp()})
	if err != nil {
		return Plan{}, fmt.Errorf("insert meal plan member: %w", err)
	}
	if n > 0 {
		if err := s.changed(ctx, planID); err != nil {
			return Plan{}, err
		}
		if s.inv != nil {
			s.inv.PlanInvited(ctx, planID, userID, inviteeID)
		}
	}
	return s.thisWeek(ctx, userID, planID)
}

// Accept turns the caller's pending invitation into a membership.
func (s *Service) Accept(ctx context.Context, userID, planID string) (Plan, error) {
	now := s.stamp()
	n, err := s.q.AcceptMealPlanMembership(ctx, sqlc.AcceptMealPlanMembershipParams{AcceptedAt: &now, PlanID: planID, UserID: userID})
	if err != nil {
		return Plan{}, fmt.Errorf("accept meal plan invitation: %w", err)
	}
	if n == 0 {
		return Plan{}, ErrNotFound
	}
	if err := s.changed(ctx, planID); err != nil {
		return Plan{}, err
	}
	return s.thisWeek(ctx, userID, planID)
}

// Leave ends the caller's membership whatever its state, so it also declines
// an invitation. The creator cannot leave their own plan.
func (s *Service) Leave(ctx context.Context, userID, planID string) error {
	row, err := s.q.GetMealPlanCreator(ctx, planID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("get meal plan creator: %w", err)
	}
	if err == nil && row.CreatedBy == userID {
		return invalid(problem.NotAllowed, "the creator cannot leave")
	}
	n, err := s.q.DeleteMealPlanMembership(ctx, sqlc.DeleteMealPlanMembershipParams{PlanID: planID, UserID: userID})
	if err != nil {
		return fmt.Errorf("delete meal plan membership: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return s.changed(ctx, planID)
}

// RemoveMember lets the creator withdraw an invitation or remove a member.
func (s *Service) RemoveMember(ctx context.Context, userID, planID, memberID string) (Plan, error) {
	n, err := s.q.DeleteMealPlanMember(ctx, sqlc.DeleteMealPlanMemberParams{PlanID: planID, MemberID: memberID, UserID: userID})
	if err != nil {
		return Plan{}, fmt.Errorf("delete meal plan member: %w", err)
	}
	if n == 0 {
		return Plan{}, ErrNotFound
	}
	if err := s.changed(ctx, planID); err != nil {
		return Plan{}, err
	}
	return s.thisWeek(ctx, userID, planID)
}
