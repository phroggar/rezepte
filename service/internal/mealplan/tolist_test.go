package mealplan_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/mealplan"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/shopping"
)

// dal is a recipe for 4 with two ingredients: 200 g Linsen, 1 Zwiebel.
func (e *env) dal(t *testing.T) recipe.Recipe {
	t.Helper()
	g, a, b := "g", 200.0, 1.0
	r, err := e.recipes.Create(context.Background(), e.a.ID, recipe.Input{
		Title: "Dal", Servings: 4, Tags: []string{},
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{
			{Quantity: &a, Unit: &g, Name: "Linsen"}, {Quantity: &b, Name: "Zwiebel"},
		}}},
		Steps: []recipe.Step{{Text: "Kochen."}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

var both = []shopping.IngredientPick{{Group: 0, Index: 0}, {Group: 0, Index: 1}}

// planned adds recipe r on Wednesday 2026-11-18 at servings as userID and
// returns the entry id.
func (e *env) planned(t *testing.T, userID, planID string, r recipe.Recipe, servings int) string {
	t.Helper()
	p, err := e.svc.Add(context.Background(), userID, planID, mon, sun, mealplan.AddEntry{Day: new("2026-11-18"), RecipeID: &r.ID, Servings: &servings})
	if err != nil {
		t.Fatal(err)
	}
	return p.Entries[len(p.Entries)-1].ID
}

// toList puts the entries on a list as userID: listID, or a new list when "".
func (e *env) toList(t *testing.T, userID, planID, listID string, entryIDs ...string) (mealplan.Plan, string) {
	t.Helper()
	in := mealplan.ToList{}
	if listID == "" {
		in.NewListName = new("Einkauf 16.–22. Nov.")
	} else {
		in.ListID = &listID
	}
	for _, id := range entryIDs {
		in.Picks = append(in.Picks, mealplan.ToListPick{EntryID: id, Include: both})
	}
	p, id, err := e.svc.ToList(context.Background(), userID, planID, mon, sun, in)
	if err != nil {
		t.Fatal(err)
	}
	return p, id
}

func (e *env) list(t *testing.T, userID, listID string) shopping.List {
	t.Helper()
	l, err := e.lists.Get(context.Background(), userID, listID)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func signaled(t *testing.T, events <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-events:
	default:
		t.Fatalf("%s did not signal the list", what)
	}
}

func TestToListLinksEntriesAtPlannedServings(t *testing.T) {
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 2)
	p, listID := e.toList(t, e.a.ID, id, "", entry)
	l := e.list(t, e.a.ID, listID)
	if l.Name != "Einkauf 16.–22. Nov." || len(l.Entries) != 1 || l.Entries[0].Servings != 2 || len(l.Items) != 2 {
		t.Fatalf("list = %+v", l)
	}
	if *l.Items[0].Quantity != 100 {
		t.Fatalf("Linsen for 2 = %v, want 100", *l.Items[0].Quantity)
	}
	if got := p.Entries[0].Lists; len(got) != 1 || got[0].ID != listID || got[0].OpenCount != 2 {
		t.Fatalf("entry lists = %+v", got)
	}
	if len(p.Lists) != 1 || p.Lists[0].ID != listID || p.Unlisted != 0 {
		t.Fatalf("plan lists = %+v, unlisted %d", p.Lists, p.Unlisted)
	}
}

func TestServingsFollowIntoList(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.shared(t)
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	before := e.list(t, e.a.ID, listID).Revision
	events, cancel := e.lists.Hub().Subscribe(listID)
	defer cancel()
	if _, err := e.svc.Update(ctx, e.b.ID, id, entry, mon, sun, mealplan.EntryChange{Servings: new(6)}); err != nil {
		t.Fatal(err)
	}
	signaled(t, events, "servings")
	l := e.list(t, e.a.ID, listID)
	if l.Entries[0].Servings != 6 || *l.Items[0].Quantity != 300 || l.Revision <= before {
		t.Fatalf("after servings 6: entry %+v, Linsen %v, revision %d (was %d)", l.Entries[0], *l.Items[0].Quantity, l.Revision, before)
	}
}

// Lists show the planned day, so a move bumps and signals every linked list
// though their rows stay as they are.
func TestMoveBumpsLinkedLists(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	before := e.list(t, e.a.ID, listID)
	events, cancel := e.lists.Hub().Subscribe(listID)
	defer cancel()
	if _, err := e.svc.Update(ctx, e.a.ID, id, entry, mon, sun, mealplan.EntryChange{Moved: true, Day: new(sun), Position: new(0)}); err != nil {
		t.Fatal(err)
	}
	signaled(t, events, "move")
	l := e.list(t, e.a.ID, listID)
	if l.Revision <= before.Revision || len(l.Entries) != 1 || len(l.Items) != len(before.Items) || *l.Entries[0].PlanDay != sun {
		t.Fatalf("after move: revision %d (was %d), %d entries, %d items, day %v", l.Revision, before.Revision, len(l.Entries), len(l.Items), l.Entries[0].PlanDay)
	}
}

func TestRemoveFollowsIntoForeignList(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.shared(t)
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry) // anna's private list
	before := e.list(t, e.a.ID, listID).Revision
	events, cancel := e.lists.Hub().Subscribe(listID)
	defer cancel()
	p, err := e.svc.Remove(ctx, e.b.ID, id, entry, mon, sun)
	if err != nil {
		t.Fatal(err)
	}
	signaled(t, events, "ben's remove")
	if len(p.Lists) != 0 {
		t.Fatalf("ben sees lists %+v", p.Lists)
	}
	l := e.list(t, e.a.ID, listID)
	if len(l.Entries) != 0 || len(l.Items) != 0 || l.OpenCount != 0 || l.Revision <= before {
		t.Fatalf("anna's list after ben's remove = %+v (revision was %d)", l, before)
	}
}

func TestRestoreBringsBackTickedBlock(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	ticked := []string{}
	for _, it := range e.list(t, e.a.ID, listID).Items {
		ticked = append(ticked, it.ID)
	}
	if _, err := e.lists.SetChecked(ctx, e.a.ID, listID, ticked, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Remove(ctx, e.a.ID, id, entry, mon, sun); err != nil {
		t.Fatal(err)
	}
	events, cancel := e.lists.Hub().Subscribe(listID)
	defer cancel()
	if _, err := e.svc.Restore(ctx, e.a.ID, id, entry, mon, sun); err != nil {
		t.Fatal(err)
	}
	signaled(t, events, "restore")
	l := e.list(t, e.a.ID, listID)
	if len(l.Items) != 2 {
		t.Fatalf("restored items = %+v", l.Items)
	}
	for i, it := range l.Items {
		if it.ID != ticked[i] || !it.Checked {
			t.Fatalf("restored item %d = %+v, want %s ticked", i, it, ticked[i])
		}
	}
}

func TestClearCheckedKeepsHiddenPlannedItems(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	l := e.list(t, e.a.ID, listID)
	if _, err := e.lists.SetChecked(ctx, e.a.ID, listID, []string{l.Items[0].ID}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Remove(ctx, e.a.ID, id, entry, mon, sun); err != nil {
		t.Fatal(err)
	}
	if _, err := e.lists.ClearChecked(ctx, e.a.ID, listID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Restore(ctx, e.a.ID, id, entry, mon, sun); err != nil {
		t.Fatal(err)
	}
	if l := e.list(t, e.a.ID, listID); len(l.Items) != 2 || !l.Items[0].Checked {
		t.Fatalf("restored after clear = %+v", l.Items)
	}
}

func TestPurgeAndDeleteFollowIntoList(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	r := e.dal(t)
	old, kept := e.planned(t, e.a.ID, id, r, 4), e.planned(t, e.a.ID, id, r, 4)
	_, listID := e.toList(t, e.a.ID, id, "", old, kept)
	if _, err := e.svc.Remove(ctx, e.a.ID, id, old, mon, sun); err != nil {
		t.Fatal(err)
	}
	e.now = e.now.Add(25 * time.Hour)
	other := e.add(t, id, new(mon), "Brot")

	before := e.list(t, e.a.ID, listID).Revision
	events, cancel := e.lists.Hub().Subscribe(listID)
	defer cancel()
	if _, err := e.svc.Remove(ctx, e.a.ID, id, other, mon, sun); err != nil { // purges old
		t.Fatal(err)
	}
	signaled(t, events, "purge")
	var n int
	if err := e.conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM shopping_list_entries WHERE list_id = ?`, listID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if l := e.list(t, e.a.ID, listID); n != 1 || l.Revision <= before {
		t.Fatalf("after purge: %d stored entries, revision %d (was %d)", n, l.Revision, before)
	}

	before = e.list(t, e.a.ID, listID).Revision
	if err := e.svc.Delete(ctx, e.a.ID, id); err != nil {
		t.Fatal(err)
	}
	signaled(t, events, "plan delete")
	if l := e.list(t, e.a.ID, listID); len(l.Entries) != 0 || len(l.Items) != 0 || l.Revision <= before {
		t.Fatalf("after plan delete = %+v (revision was %d)", l, before)
	}
}

func TestPlanHidesForeignLists(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.shared(t)
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	p, err := e.svc.Get(ctx, e.b.ID, id, mon, sun)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Entries[0].Lists) != 0 || len(p.Lists) != 0 || p.Unlisted != 1 {
		t.Fatalf("ben sees entry lists %+v, plan lists %+v, unlisted %d", p.Entries[0].Lists, p.Lists, p.Unlisted)
	}
	if _, err := e.lists.Get(ctx, e.b.ID, listID); !errors.Is(err, shopping.ErrNotFound) {
		t.Fatalf("ben reads anna's list: %v", err)
	}
}

func TestToListSkipsOnlyAccessibleLinks(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.shared(t)
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, annas := e.toList(t, e.a.ID, id, "", entry)
	e.toList(t, e.a.ID, id, annas, entry)
	if l := e.list(t, e.a.ID, annas); len(l.Entries) != 1 {
		t.Fatalf("anna's second ToList added again: %d entries", len(l.Entries))
	}
	bens, err := e.lists.Create(ctx, e.b.ID, "Bens Einkauf")
	if err != nil {
		t.Fatal(err)
	}
	p, _ := e.toList(t, e.b.ID, id, bens.ID, entry)
	if l := e.list(t, e.b.ID, bens.ID); len(l.Entries) != 1 {
		t.Fatalf("ben's ToList skipped an entry only on anna's list: %d entries", len(l.Entries))
	}
	if got := p.Entries[0].Lists; len(got) != 1 || got[0].ID != bens.ID {
		t.Fatalf("ben's entry lists = %+v", got)
	}
}

func TestToListNeedsListAccess(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.shared(t)
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	annas, err := e.lists.Create(ctx, e.a.ID, "Annas Einkauf")
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = e.svc.ToList(ctx, e.b.ID, id, mon, sun, mealplan.ToList{ListID: &annas.ID, Picks: []mealplan.ToListPick{{EntryID: entry, Include: both}}})
	if !errors.Is(err, shopping.ErrNotFound) {
		t.Fatalf("ben onto anna's list = %v, want shopping.ErrNotFound", err)
	}
	if _, _, err := e.svc.ToList(ctx, e.b.ID, e.plan(t).ID, mon, sun, mealplan.ToList{NewListName: new("x"), Picks: []mealplan.ToListPick{{EntryID: entry, Include: both}}}); !errors.Is(err, mealplan.ErrNotFound) {
		t.Fatalf("ben from anna's unshared plan = %v, want ErrNotFound", err)
	}
	if ls, _ := e.lists.Lists(ctx, e.b.ID); len(ls) != 0 {
		t.Fatalf("refused ToList left lists %+v", ls)
	}
}

func TestDeletedListReleasesEntries(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	if err := e.lists.Delete(ctx, e.a.ID, listID); err != nil {
		t.Fatal(err)
	}
	p, err := e.svc.Get(ctx, e.a.ID, id, mon, sun)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Entries[0].Lists) != 0 || len(p.Lists) != 0 || p.Unlisted != 1 {
		t.Fatalf("after list delete: entry lists %+v, plan lists %+v, unlisted %d", p.Entries[0].Lists, p.Lists, p.Unlisted)
	}
}

func TestFreeTextNeverGoesOnList(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	entry := e.add(t, id, new(mon), "Pizza bestellen")
	_, _, err := e.svc.ToList(ctx, e.a.ID, id, mon, sun, mealplan.ToList{NewListName: new("x"), Picks: []mealplan.ToListPick{{EntryID: entry, Include: both}}})
	if !errors.Is(err, mealplan.ErrInvalid) {
		t.Fatalf("free text onto list = %v, want ErrInvalid", err)
	}
	if ls, _ := e.lists.Lists(ctx, e.a.ID); len(ls) != 0 {
		t.Fatalf("refused ToList left lists %+v", ls)
	}
}

func TestListDayOfPlannedEntry(t *testing.T) {
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, listID := e.toList(t, e.a.ID, id, "", entry)
	en := e.list(t, e.a.ID, listID).Entries[0]
	if en.PlanDay == nil || *en.PlanDay != "2026-11-18" || en.PlanID == nil || *en.PlanID != id {
		t.Fatalf("list entry = %+v", en)
	}
}

func TestToListAddsToASecondList(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.shared(t)
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	_, first := e.toList(t, e.a.ID, id, "", entry)
	// Without the flag an entry on any of anna's lists is skipped.
	_, skipped := e.toList(t, e.a.ID, id, "", entry)
	if n := len(e.list(t, e.a.ID, skipped).Entries); n != 0 {
		t.Fatalf("bulk ToList put a listed entry on a second list: %d entries", n)
	}
	one := func(in mealplan.ToList) mealplan.Plan {
		t.Helper()
		in.AlsoListed = true
		in.Picks = []mealplan.ToListPick{{EntryID: entry, Include: both}}
		p, _, err := e.svc.ToList(ctx, e.a.ID, id, mon, sun, in)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := one(mealplan.ToList{NewListName: new("Zweite")})
	if got := p.Entries[0].Lists; len(got) != 2 || got[0].ID != first || got[1].ID == first {
		t.Fatalf("entry lists = %+v, want %s and the new one", got, first)
	}
	// With the flag, the list it is on already still skips it.
	one(mealplan.ToList{ListID: &first})
	if n := len(e.list(t, e.a.ID, first).Entries); n != 1 {
		t.Fatalf("AlsoListed added again to the same list: %d entries", n)
	}
}

// A list member outside the plan a block came from gets no plan name, only
// who put it there; a member of the plan gets the name, and the personal
// plan reads as the reader's own.
func TestListEntriesNameThePlanOnlyToItsMembers(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	house := e.plan(t).ID // anna's, ben is not in it
	r := e.dal(t)
	_, listID := e.toList(t, e.a.ID, house, "", e.planned(t, e.a.ID, house, r, 4))
	own, _, err := e.svc.Plans(ctx, e.a.ID)
	if err != nil {
		t.Fatal(err)
	}
	var personal string
	for _, p := range own {
		if p.Personal {
			personal = p.ID
		}
	}
	e.toList(t, e.a.ID, personal, listID, e.planned(t, e.a.ID, personal, r, 2))
	if _, err := e.lists.AddRecipe(ctx, e.a.ID, listID, r.ID, 4, both); err != nil {
		t.Fatal(err)
	}
	if _, err := e.lists.Invite(ctx, e.a.ID, listID, e.b.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.lists.Accept(ctx, e.b.ID, listID); err != nil {
		t.Fatal(err)
	}

	type ref struct {
		plan, name, adder string
		member, personal  bool
	}
	str := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	of := func(r shopping.PlanRef) ref {
		adder := ""
		if r.PlanAddedBy.V != nil {
			adder = r.PlanAddedBy.V.ID
		}
		return ref{str(r.PlanID), str(r.PlanName), adder, r.PlanMember, r.PlanPersonal}
	}
	adder := e.a.ID
	for _, c := range []struct {
		who  string
		want []ref
	}{
		{e.a.ID, []ref{{house, "Haushalt", adder, true, false}, {personal, "", adder, true, true}, {}}},
		{e.b.ID, []ref{{house, "", adder, false, false}, {personal, "", adder, false, false}, {}}},
	} {
		l := e.list(t, c.who, listID)
		var got []ref
		for _, en := range l.Entries {
			got = append(got, of(en.PlanRef))
			if (en.PlanEntryID == nil) != (en.PlanID == nil) {
				t.Errorf("entry %+v: plan entry id and plan id disagree", en)
			}
		}
		if len(got) != 3 || got[0] != c.want[0] || got[1] != c.want[1] || got[2] != c.want[2] {
			t.Errorf("%s reads list entries %+v, want %+v", c.who, got, c.want)
		}
		sums, err := e.lists.Lists(ctx, c.who)
		if err != nil || len(sums) != 1 || len(sums[0].Recipes) != 3 {
			t.Fatalf("%s overview = %+v, %v", c.who, sums, err)
		}
		for i, sr := range sums[0].Recipes {
			if of(sr.PlanRef) != c.want[i] {
				t.Errorf("%s overview recipe %d = %+v, want %+v", c.who, i, of(sr.PlanRef), c.want[i])
			}
		}
	}
}

// The preview shows a recipe at its own servings as typed, scaled and
// rounded otherwise, as the list it would go on does.
func TestPreviewKeepsTypedQuantitiesAtBaseline(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	kg, flour := "kg", 1.1
	r, err := e.recipes.Create(ctx, e.a.ID, recipe.Input{
		Title: "Brot", Servings: 4, Tags: []string{},
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Quantity: &flour, Unit: &kg, Name: "Mehl"}}}},
		Steps:            []recipe.Step{{Text: "Backen."}},
	})
	if err != nil {
		t.Fatal(err)
	}
	e.planned(t, e.a.ID, id, r, 4)
	e.planned(t, e.a.ID, id, r, 8)
	got, err := e.svc.Preview(ctx, e.a.ID, id, mon, sun, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || *got[0].Ingredients[0].Quantity != 1.1 || *got[1].Ingredients[0].Quantity != 2.25 {
		t.Fatalf("preview = %+v", got)
	}
}

// Servings and a move in one PATCH are one change: the plan and every list
// the entry is on count one revision, not two.
func TestUpdateIsOneChange(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	id := e.plan(t).ID
	entry := e.planned(t, e.a.ID, id, e.dal(t), 4)
	p, listID := e.toList(t, e.a.ID, id, "", entry)
	before := e.list(t, e.a.ID, listID).Revision
	p2, err := e.svc.Update(ctx, e.a.ID, id, entry, mon, sun, mealplan.EntryChange{Moved: true, Day: new(sun), Servings: new(6)})
	if err != nil {
		t.Fatal(err)
	}
	l := e.list(t, e.a.ID, listID)
	if p2.Revision != p.Revision+1 || l.Revision != before+1 {
		t.Fatalf("revisions: plan %d → %d, list %d → %d", p.Revision, p2.Revision, before, l.Revision)
	}
	if l.Entries[0].Servings != 6 || *l.Entries[0].PlanDay != sun {
		t.Fatalf("list entry = %+v", l.Entries[0])
	}
}

// emptied puts a planned entry on a new list and removes its items, as
// "Remove done" does after shopping.
func (e *env) emptied(t *testing.T) (planID, entry, listID string) {
	t.Helper()
	planID = e.plan(t).ID
	entry = e.planned(t, e.a.ID, planID, e.dal(t), 4)
	_, listID = e.toList(t, e.a.ID, planID, "", entry)
	l := e.list(t, e.a.ID, listID)
	if _, err := e.lists.RemoveItems(context.Background(), e.a.ID, listID, []string{l.Items[0].ID, l.Items[1].ID}); err != nil {
		t.Fatal(err)
	}
	return planID, entry, listID
}

func entryOf(t *testing.T, p mealplan.Plan, id string) mealplan.PlanEntry {
	t.Helper()
	for _, en := range p.Entries {
		if en.ID == id {
			return en
		}
	}
	t.Fatalf("entry %s not in plan", id)
	return mealplan.PlanEntry{}
}

// After shopping, the emptied block leaves the list but the plan still
// counts its meal as listed, and a bulk add skips it.
func TestEmptiedBlockStaysListed(t *testing.T) {
	e := setup(t)
	planID, entry, listID := e.emptied(t)
	if l := e.list(t, e.a.ID, listID); len(l.Entries) != 0 {
		t.Fatalf("entries = %+v", l.Entries)
	}
	p, err := e.svc.Get(mealplan.WithToday(context.Background(), mon), e.a.ID, planID, mon, sun)
	if err != nil {
		t.Fatal(err)
	}
	if links := entryOf(t, p, entry).Lists; len(links) != 1 || !links[0].Cleared {
		t.Fatalf("links = %+v", links)
	}
	if p.Unlisted != 0 {
		t.Fatalf("unlisted = %d", p.Unlisted)
	}
	e.toList(t, e.a.ID, planID, listID, entry)
	if l := e.list(t, e.a.ID, listID); len(l.Items) != 0 {
		t.Fatalf("bulk add re-added %+v", l.Items)
	}
}

// Putting the meal on that list again on purpose replaces the emptied block.
func TestReaddReplacesClearedBlock(t *testing.T) {
	e := setup(t)
	planID, entry, listID := e.emptied(t)
	in := mealplan.ToList{ListID: &listID, AlsoListed: true, Picks: []mealplan.ToListPick{{EntryID: entry, Include: both}}}
	p, _, err := e.svc.ToList(context.Background(), e.a.ID, planID, mon, sun, in)
	if err != nil {
		t.Fatal(err)
	}
	if l := e.list(t, e.a.ID, listID); len(l.Entries) != 1 || len(l.Items) != 2 {
		t.Fatalf("entries/items = %d/%d", len(l.Entries), len(l.Items))
	}
	if links := entryOf(t, p, entry).Lists; len(links) != 1 || links[0].Cleared {
		t.Fatalf("links = %+v", links)
	}
}

// Re-adding one meal replaces its own cleared block only; the week's other
// shopped meals keep their links.
func TestReaddReplacesOnlyThePickedBlock(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	planID := e.plan(t).ID
	r := e.dal(t)
	a, b := e.planned(t, e.a.ID, planID, r, 4), e.planned(t, e.a.ID, planID, r, 4)
	_, listID := e.toList(t, e.a.ID, planID, "", a, b)
	l := e.list(t, e.a.ID, listID)
	ids := make([]string, 0, len(l.Items))
	for _, it := range l.Items {
		ids = append(ids, it.ID)
	}
	if _, err := e.lists.RemoveItems(ctx, e.a.ID, listID, ids); err != nil {
		t.Fatal(err)
	}
	in := mealplan.ToList{ListID: &listID, AlsoListed: true, Picks: []mealplan.ToListPick{{EntryID: a, Include: both}}}
	if _, _, err := e.svc.ToList(ctx, e.a.ID, planID, mon, sun, in); err != nil {
		t.Fatal(err)
	}
	p, err := e.svc.Get(mealplan.WithToday(ctx, mon), e.a.ID, planID, mon, sun)
	if err != nil {
		t.Fatal(err)
	}
	if links := entryOf(t, p, b).Lists; len(links) != 1 || !links[0].Cleared || p.Unlisted != 0 {
		t.Fatalf("other entry links = %+v, unlisted = %d", links, p.Unlisted)
	}
}
