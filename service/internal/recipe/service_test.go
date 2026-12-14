package recipe_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/user"
)

func loadFixtures(t *testing.T) []recipe.Input {
	t.Helper()
	// "de": every test built on this fixture (here, search_test.go and
	// handler_test.go) keys off the German sample titles and search terms.
	in, err := recipe.Samples("de")
	if err != nil {
		t.Fatal(err)
	}
	if len(in) != 17 {
		t.Fatalf("fixtures = %d, want 17", len(in))
	}
	return in
}

func setup(t *testing.T) (*recipe.Service, string) {
	t.Helper()
	conn := dbtest.Open(t)
	testConns[t] = conn
	t.Cleanup(func() { delete(testConns, t) })
	u, err := user.NewService(conn, "").Create(context.Background(), user.CreateParams{Username: "sam", Password: "pw", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	return recipe.NewService(conn, ""), u.ID
}

// testConns lets createUser find the database setup opened for the current
// test and add a second user to it, without reaching into the database
// directly from the test and without changing setup's signature - other
// test files in this package call setup(t) expecting exactly its current
// two return values. Keyed by *testing.T rather than a single shared
// variable purely so each test's entry doesn't clobber another's; this map
// is not synchronized and none of these tests call t.Parallel() - adding it
// to any test that uses setup/createUser would race on concurrent map
// access and needs a mutex added here first, not just the key change.
var testConns = map[*testing.T]*sql.DB{}

// adminActor is the setup user as an actor; setup creates it as an admin.
func adminActor(id string) user.User { return user.User{ID: id, Role: user.RoleAdmin} }

// createUser adds a second user to the database setup opened for the
// current test, mirroring how setup creates the first one, and returns
// their id.
func createUser(t *testing.T, username string) string { //nolint:unparam // helper mirrors brief signature; every current call site happens to use the same username
	t.Helper()
	conn, ok := testConns[t]
	if !ok {
		t.Fatal("createUser: call setup(t) first")
	}
	u, err := user.NewService(conn, "").Create(context.Background(), user.CreateParams{Username: username, Password: "pw", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	return u.ID
}

// createUserWithProfile is createUser plus a display name and color,
// for tests that need to assert on what a card or facet shows for the
// author rather than just who they are.
func createUserWithProfile(t *testing.T, username, displayName string, color user.Color) string {
	t.Helper()
	conn, ok := testConns[t]
	if !ok {
		t.Fatal("createUserWithProfile: call setup(t) first")
	}
	u, err := user.NewService(conn, "").Create(context.Background(), user.CreateParams{
		Username: username, Password: "pw", Role: user.RoleAdmin,
		DisplayName: displayName, Color: color,
	})
	if err != nil {
		t.Fatal(err)
	}
	return u.ID
}

func TestCreateAndReadBack(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	in := loadFixtures(t)[0] // Königsberger Klopse
	created, err := svc.Create(ctx, uid, in)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.Slug != "koenigsberger-klopse" || created.ID == "" || created.CreatedBy.ID != uid {
		t.Fatalf("unexpected: %+v", created)
	}
	got, err := svc.BySlug(ctx, "koenigsberger-klopse")
	if err != nil {
		t.Fatalf("BySlug: %v", err)
	}
	if len(got.IngredientGroups) != 2 || got.IngredientGroups[0].Name == nil || *got.IngredientGroups[0].Name != "Klopse" {
		t.Fatalf("groups = %+v", got.IngredientGroups)
	}
	if len(got.Steps) != len(in.Steps) || len(got.Tags) != 2 || got.Tags[0] != "fleisch" {
		t.Fatalf("steps/tags = %d/%v", len(got.Steps), got.Tags)
	}
	if got.Images == nil {
		t.Fatal("images must be an empty array, not null")
	}
}

func TestSlugCollisionGetsNumbered(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	in := loadFixtures(t)[10] // Frikadellen
	a, _ := svc.Create(ctx, uid, in)
	b, err := svc.Create(ctx, uid, in)
	if err != nil {
		t.Fatal(err)
	}
	if a.Slug != "frikadellen" || b.Slug != "frikadellen-2" {
		t.Fatalf("slugs = %q, %q", a.Slug, b.Slug)
	}
}

func TestUpdateReplacesChildrenAndKeepsSlug(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	fx := loadFixtures(t)
	created, _ := svc.Create(ctx, uid, fx[3]) // Käsespätzle
	in := fx[3]
	in.Title = "Käsespätzle deluxe"
	in.Tags = []string{"Vegetarisch", "neu"}
	in.IngredientGroups = in.IngredientGroups[:1]
	in.Steps = []recipe.Step{{Text: "Alles mischen."}}
	updated, err := svc.Update(ctx, created.ID, adminActor(uid), in)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Slug != created.Slug || updated.Title != "Käsespätzle deluxe" {
		t.Fatalf("slug/title = %q/%q", updated.Slug, updated.Title)
	}
	if len(updated.IngredientGroups) != 1 || len(updated.Steps) != 1 || len(updated.Tags) != 2 || updated.Tags[1] != "vegetarisch" {
		t.Fatalf("children = %+v", updated)
	}
	if _, err := svc.Update(ctx, "missing", adminActor(uid), in); !errors.Is(err, recipe.ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
}

func TestDeleteCascadesAndDropsOrphanTags(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	created, _ := svc.Create(ctx, uid, loadFixtures(t)[10]) // Rote Grütze: süß, dessert
	if err := svc.Delete(ctx, created.ID, adminActor(uid)); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ByID(ctx, created.ID); !errors.Is(err, recipe.ErrNotFound) {
		t.Fatalf("after delete: %v", err)
	}
	if err := svc.Delete(ctx, created.ID, adminActor(uid)); !errors.Is(err, recipe.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	tags, err := svc.TagsFor(ctx, recipe.ListParams{})
	if err != nil || len(tags) != 0 {
		t.Fatalf("tags after delete = %v, %v", tags, err)
	}
}

func TestAllFixturesCreate(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	for _, in := range loadFixtures(t) {
		if _, err := svc.Create(ctx, uid, in); err != nil {
			t.Fatalf("%s: %v", in.Title, err)
		}
	}
}

func TestReservedSlugIsSkipped(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	in := loadFixtures(t)[0]
	in.Title = "New"
	created, err := svc.Create(ctx, uid, in)
	if err != nil {
		t.Fatal(err)
	}
	// "new" belongs to the frontend's /recipes/new editor route, so the
	// recipe has to take the numbered slug instead of shadowing it.
	if created.Slug != "new-2" {
		t.Fatalf("slug = %q, want %q", created.Slug, "new-2")
	}
}

func TestLoadListsImagesInPositionOrderWithCover(t *testing.T) {
	ctx := context.Background()
	conn := dbtest.Open(t)
	u, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "sam", Password: "pw", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	svc := recipe.NewService(conn, "")
	created, err := svc.Create(ctx, u.ID, loadFixtures(t)[0])
	if err != nil {
		t.Fatal(err)
	}
	q := sqlc.New(conn)
	for i, id := range []string{"img-b", "img-a"} {
		if _, err := q.InsertImage(ctx, sqlc.InsertImageParams{
			ID: id, RecipeID: created.ID, Filename: id + ".jpg", Width: 2400, Height: 1600,
			SizeBytes: 1, Position: int64(1 - i), CreatedAt: db.FormatTime(time.Now()),
		}); err != nil {
			t.Fatal(err)
		}
	}
	cover := "img-a"
	if err := q.SetRecipeCover(ctx, sqlc.SetRecipeCoverParams{CoverImageID: &cover, UpdatedBy: u.ID, UpdatedAt: db.FormatTime(time.Now()), ID: created.ID}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Images) != 2 || got.Images[0].ID != "img-a" || got.Images[0].Position != 0 || got.Images[1].ID != "img-b" {
		t.Fatalf("images = %+v", got.Images)
	}
	if got.Images[0].Width != 2400 || got.Images[0].Height != 1600 {
		t.Fatalf("dims = %+v", got.Images[0])
	}
	if got.CoverImageID == nil || *got.CoverImageID != "img-a" {
		t.Fatalf("cover = %v", got.CoverImageID)
	}
}

func TestDeleteRemovesImageDirectory(t *testing.T) {
	ctx := context.Background()
	conn := dbtest.Open(t)
	u, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "sam", Password: "pw", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	svc := recipe.NewService(conn, dir)
	created, err := svc.Create(ctx, u.ID, loadFixtures(t)[1])
	if err != nil {
		t.Fatal(err)
	}
	recipeDir := filepath.Join(dir, created.ID)
	if err := os.MkdirAll(recipeDir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(recipeDir, "x.jpg"), []byte("jpg"), 0o600); err != nil {
		t.Fatal(err)
	}
	photoDir := recipe.CommentImageDir(dir, created.ID, "photo")
	if err := os.MkdirAll(photoDir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(photoDir, "photo.jpg"), []byte("jpg"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.Delete(ctx, created.ID, u); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(recipeDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("image dir still there: %v", err)
	}
	if _, err := os.Stat(photoDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("comment photo dir still there: %v", err)
	}
}

func TestFavoriteRoundTrip(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	created, err := svc.Create(ctx, uid, loadFixtures(t)[0])
	if err != nil {
		t.Fatal(err)
	}

	if err := svc.SetFavorite(ctx, uid, created.ID, true); err != nil {
		t.Fatal(err)
	}
	p, err := svc.List(ctx, recipe.ListParams{UserID: uid})
	if err != nil {
		t.Fatal(err)
	}
	if !p.Items[0].Favorite {
		t.Fatal("card must report the star")
	}

	// Setting it twice must not fail - the star is a state, not an event.
	if err := svc.SetFavorite(ctx, uid, created.ID, true); err != nil {
		t.Fatalf("second set: %v", err)
	}

	if err := svc.SetFavorite(ctx, uid, created.ID, false); err != nil {
		t.Fatal(err)
	}
	p, err = svc.List(ctx, recipe.ListParams{UserID: uid})
	if err != nil {
		t.Fatal(err)
	}
	if p.Items[0].Favorite {
		t.Fatal("star must be gone")
	}
}

func TestFavoritesAreNotSharedBetweenUsers(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	other := createUser(t, "zweite@example.com")
	created, err := svc.Create(ctx, uid, loadFixtures(t)[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.SetFavorite(ctx, uid, created.ID, true); err != nil {
		t.Fatal(err)
	}
	p, err := svc.List(ctx, recipe.ListParams{UserID: other})
	if err != nil {
		t.Fatal(err)
	}
	if p.Items[0].Favorite {
		t.Fatal("another user's star must not show")
	}
}

// TestDeletingFavoriteOnlyAffectsCaller is the write-side counterpart to
// TestFavoritesAreNotSharedBetweenUsers: it isn't enough that user B can't
// see user A's star, user B must also be unable to clear it. Both users
// favorite the same recipe, user B unfavorites it, and user A's star
// must remain.
func TestDeletingFavoriteOnlyAffectsCaller(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	other := createUser(t, "zweite@example.com")
	created, err := svc.Create(ctx, uid, loadFixtures(t)[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.SetFavorite(ctx, uid, created.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetFavorite(ctx, other, created.ID, true); err != nil {
		t.Fatal(err)
	}

	if err := svc.SetFavorite(ctx, other, created.ID, false); err != nil {
		t.Fatal(err)
	}

	p, err := svc.List(ctx, recipe.ListParams{UserID: uid})
	if err != nil {
		t.Fatal(err)
	}
	if !p.Items[0].Favorite {
		t.Fatal("user A's star must survive user B's delete")
	}
	p, err = svc.List(ctx, recipe.ListParams{UserID: other})
	if err != nil {
		t.Fatal(err)
	}
	if p.Items[0].Favorite {
		t.Fatal("user B's star must be gone")
	}
}

// TestIsFavoriteRespectsCaller is IsFavorite's isolation check, the
// method the handler uses to fill Recipe.Favorite on the detail
// lookups: only the user who starred a recipe sees it as a favorite
// through this path either.
func TestIsFavoriteRespectsCaller(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	other := createUser(t, "zweite@example.com")
	created, err := svc.Create(ctx, uid, loadFixtures(t)[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.SetFavorite(ctx, uid, created.ID, true); err != nil {
		t.Fatal(err)
	}

	fav, err := svc.IsFavorite(ctx, uid, created.ID)
	if err != nil || !fav {
		t.Fatalf("owner: fav=%v err=%v", fav, err)
	}
	fav, err = svc.IsFavorite(ctx, other, created.ID)
	if err != nil || fav {
		t.Fatalf("other user: fav=%v err=%v", fav, err)
	}
	fav, err = svc.IsFavorite(ctx, "", created.ID)
	if err != nil || fav {
		t.Fatalf("empty user id: fav=%v err=%v", fav, err)
	}
}

// TestSetFavoriteOnMissingRecipeReturnsErrNotFound pins SetFavorite's
// existence check: starring (on=true) a recipe id that doesn't exist must
// report ErrNotFound rather than surfacing the underlying foreign key
// violation INSERT OR IGNORE does not swallow. Unstarring (on=false) the
// same missing id must not error at all - removing a favorite for a
// recipe that's already gone is a no-op, not a failure.
func TestSetFavoriteOnMissingRecipeReturnsErrNotFound(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)

	if err := svc.SetFavorite(ctx, uid, "missing", true); !errors.Is(err, recipe.ErrNotFound) {
		t.Fatalf("star missing recipe: %v", err)
	}
	if err := svc.SetFavorite(ctx, uid, "missing", false); err != nil {
		t.Fatalf("unstar missing recipe must be a no-op: %v", err)
	}
}

func TestUpdateRecordsTheEditor(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	editor := createUser(t, "mara")
	in := loadFixtures(t)[3] // Käsespätzle
	created, err := svc.Create(ctx, uid, in)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	// A recipe nobody has edited yet names its author on both sides.
	if created.CreatedBy.ID != uid || created.UpdatedBy.ID != uid {
		t.Fatalf("after create: createdBy = %q, updatedBy = %q, want both %q", created.CreatedBy.ID, created.UpdatedBy.ID, uid)
	}

	in.Title = "Käsespätzle deluxe"
	updated, err := svc.Update(ctx, created.ID, adminActor(editor), in)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.UpdatedBy.ID != editor {
		t.Fatalf("updatedBy = %q, want the editor %q", updated.UpdatedBy.ID, editor)
	}
	if updated.CreatedBy.ID != uid {
		t.Fatalf("createdBy = %q, want the original author %q", updated.CreatedBy.ID, uid)
	}
}

// The detail view shows names without a second request, so the recipe
// carries them itself.
func TestRecipeCarriesAuthorNames(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	editor := createUser(t, "mara")
	created, err := svc.Create(ctx, uid, loadFixtures(t)[3])
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.CreatedBy.DisplayName != "sam" || created.UpdatedBy.DisplayName != "sam" {
		t.Fatalf("after create: %q / %q, want both \"sam\"", created.CreatedBy.DisplayName, created.UpdatedBy.DisplayName)
	}

	updated, err := svc.Update(ctx, created.ID, adminActor(editor), loadFixtures(t)[3])
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.CreatedBy.DisplayName != "sam" || updated.UpdatedBy.DisplayName != "mara" {
		t.Fatalf("after update: %q / %q, want \"sam\" / \"mara\"", updated.CreatedBy.DisplayName, updated.UpdatedBy.DisplayName)
	}

	bySlug, err := svc.BySlug(ctx, created.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if bySlug.UpdatedBy.DisplayName != "mara" {
		t.Fatalf("BySlug: updatedByName = %q, want \"mara\"", bySlug.UpdatedBy.DisplayName)
	}
}

func TestCardsCarryTheAuthorsPerson(t *testing.T) {
	ctx := context.Background()
	svc, _ := setup(t)
	authorID := createUserWithProfile(t, "mia", "Sam der Koch", "teal")

	created, err := svc.Create(ctx, authorID, loadFixtures(t)[0])
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	page, err := svc.List(ctx, recipe.ListParams{})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(page.Items) != 1 || page.Items[0].ID != created.ID {
		t.Fatalf("page.Items = %+v, want just %q", page.Items, created.ID)
	}
	card := page.Items[0]
	want := recipe.Person{ID: authorID, Username: "mia", DisplayName: "Sam der Koch", Color: "teal"}
	if card.CreatedBy != want || card.UpdatedBy != want {
		t.Errorf("card people = %+v / %+v; want %+v for both", card.CreatedBy, card.UpdatedBy, want)
	}

	detail, err := svc.ByID(ctx, card.ID)
	if err != nil {
		t.Fatalf("by id: %v", err)
	}
	if detail.CreatedBy != want || detail.UpdatedBy != want {
		t.Errorf("detail people = %+v / %+v; want %+v for both", detail.CreatedBy, detail.UpdatedBy, want)
	}

	// The "added by" facet carries the same person, the picture included, so
	// its chips show who it is the way a card does.
	picture := "pic1"
	if _, err := testConns[t].ExecContext(ctx, "UPDATE users SET avatar_id = ? WHERE id = ?", picture, authorID); err != nil {
		t.Fatal(err)
	}
	want.AvatarID = &picture
	authors, err := svc.Authors(ctx)
	if err != nil {
		t.Fatalf("authors: %v", err)
	}
	if len(authors) != 1 || authors[0].Count != 1 {
		t.Fatalf("authors = %+v, want exactly one, with one recipe", authors)
	}
	got := authors[0].Person
	if got.ID != want.ID || got.Username != want.Username || got.DisplayName != want.DisplayName ||
		got.Color != want.Color || got.AvatarID == nil || *got.AvatarID != picture {
		t.Errorf("facet person = %+v; want %+v with avatar %q", got, want, picture)
	}
}

func TestCreateAndLoadRoundTripsReferences(t *testing.T) {
	svc, userID := setup(t)
	ctx := context.Background()

	teig, fuellung := "Teig", "Füllung"
	in := recipe.Input{
		Title:    "Maultaschen",
		Servings: 4,
		IngredientGroups: []recipe.IngredientGroup{
			{Name: &teig, Ingredients: []recipe.Ingredient{{Name: "Ei", Quantity: new(float64(3))}}},
			{Name: &fuellung, Ingredients: []recipe.Ingredient{{Name: "Ei", Quantity: new(float64(1))}}},
		},
		Steps: []recipe.Step{
			{Text: "Mehl und Ei verkneten.", References: []recipe.IngredientRef{
				{Word: "Ei", GroupName: &teig, IngredientName: "Ei"},
			}},
			{Text: "Spinat mit Ei vermengen.", References: []recipe.IngredientRef{
				{Word: "Ei", GroupName: &fuellung, IngredientName: "Ei"},
			}},
		},
	}

	created, err := svc.Create(ctx, userID, in)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if len(got.Steps) != 2 {
		t.Fatalf("steps = %d, want 2", len(got.Steps))
	}
	if n := len(got.Steps[0].References); n != 1 {
		t.Fatalf("step 0 references = %d, want 1", n)
	}
	if g := got.Steps[0].References[0].GroupName; g == nil || *g != "Teig" {
		t.Errorf("step 0 group = %v, want Teig", g)
	}
	if g := got.Steps[1].References[0].GroupName; g == nil || *g != "Füllung" {
		t.Errorf("step 1 group = %v, want Füllung", g)
	}
}

// TestCreateAndLoadRoundTripsReferencesWithinOneGroup pins the ingredient
// index within a single group. TestCreateAndLoadRoundTripsReferences above
// only discriminates by group (both ingredients there are named "Ei"), so
// it would catch a group/ingredient axis swap but not an off-by-one within
// one group's ingredient list. Here both ingredients live in the same
// (unnamed) group and are named differently, so a wrong index resolves to
// the wrong name.
func TestCreateAndLoadRoundTripsReferencesWithinOneGroup(t *testing.T) {
	svc, userID := setup(t)
	ctx := context.Background()

	in := recipe.Input{
		Title:    "Gurkensalat",
		Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{
			{Ingredients: []recipe.Ingredient{
				{Name: "Gurke", Quantity: new(float64(1))},
				{Name: "Essig", Quantity: new(float64(2))},
			}},
		},
		Steps: []recipe.Step{
			{Text: "Gurke hobeln und mit Essig anmachen.", References: []recipe.IngredientRef{
				{Word: "Gurke", IngredientName: "Gurke"},
				{Word: "Essig", IngredientName: "Essig"},
			}},
		},
	}

	created, err := svc.Create(ctx, userID, in)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if n := len(got.Steps[0].References); n != 2 {
		t.Fatalf("references = %d, want 2", n)
	}
	byWord := make(map[string]string, 2)
	for _, r := range got.Steps[0].References {
		byWord[r.Word] = r.IngredientName
	}
	if byWord["Gurke"] != "Gurke" {
		t.Errorf(`reference for word "Gurke" resolved to ingredient %q, want "Gurke"`, byWord["Gurke"])
	}
	if byWord["Essig"] != "Essig" {
		t.Errorf(`reference for word "Essig" resolved to ingredient %q, want "Essig"`, byWord["Essig"])
	}
}

func TestReferencesSerializeAsEmptySliceNotNil(t *testing.T) {
	svc, userID := setup(t)
	ctx := context.Background()
	created, err := svc.Create(ctx, userID, recipe.Input{
		Title: "Ohne", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Salz"}}}},
		Steps:            []recipe.Step{{Text: "Salzen."}},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got.Steps[0].References == nil {
		t.Fatal("References is nil; it must marshal as [] so GET->PUT round-trips")
	}
}

func TestUpdateRewritesReferences(t *testing.T) {
	svc, userID := setup(t)
	ctx := context.Background()
	created, err := svc.Create(ctx, userID, recipe.Input{
		Title: "Suppe", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Möhre", Quantity: new(float64(2))}}}},
		Steps: []recipe.Step{{Text: "Möhre würfeln.", References: []recipe.IngredientRef{
			{Word: "Möhre", IngredientName: "Möhre"},
		}}},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	// Drop the reference; the row must not survive.
	in := created.Input
	in.Steps[0].References = nil
	if _, err := svc.Update(ctx, created.ID, adminActor(userID), in); err != nil {
		t.Fatalf("update: %v", err)
	}
	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if n := len(got.Steps[0].References); n != 0 {
		t.Fatalf("references = %d after removal, want 0", n)
	}
}

// TestUpdateDroppingAReferencedIngredientStillLoads covers a document
// rewrite that drops a referenced ingredient: the recipe must still save
// and reload cleanly, keeping only the reference to the ingredient that
// survives. It does not exercise the ingredient_id cascade on
// step_references - Update always calls DeleteStepsByRecipe first, which
// already removes every reference row for this recipe via the step_id
// cascade, so this test would pass unchanged against a build with no
// ingredient-side cascade at all. That cascade is covered one layer down,
// in internal/db/db_test.go (TestStepReferencesCascadeOnIngredientDelete),
// where an ingredient can be deleted directly while its step row survives.
func TestUpdateDroppingAReferencedIngredientStillLoads(t *testing.T) {
	svc, userID := setup(t)
	ctx := context.Background()
	created, err := svc.Create(ctx, userID, recipe.Input{
		Title: "Salat", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{
			{Name: "Gurke", Quantity: new(float64(1))},
			{Name: "Tomate", Quantity: new(float64(2))},
		}}},
		Steps: []recipe.Step{{Text: "Gurke und Tomate schneiden.", References: []recipe.IngredientRef{
			{Word: "Gurke", IngredientName: "Gurke"},
			{Word: "Tomate", IngredientName: "Tomate"},
		}}},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	// Drop the "Gurke" ingredient entirely; its step still names it in the
	// text, but no longer carries a reference to it.
	in := created.Input
	in.IngredientGroups[0].Ingredients = in.IngredientGroups[0].Ingredients[1:]
	in.Steps[0].References = []recipe.IngredientRef{
		{Word: "Tomate", IngredientName: "Tomate"},
	}
	if _, err := svc.Update(ctx, created.ID, adminActor(userID), in); err != nil {
		t.Fatalf("update: %v", err)
	}

	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("get after update: %v", err)
	}
	if len(got.IngredientGroups[0].Ingredients) != 1 || got.IngredientGroups[0].Ingredients[0].Name != "Tomate" {
		t.Fatalf("ingredients = %+v, want only Tomate", got.IngredientGroups[0].Ingredients)
	}
	if n := len(got.Steps[0].References); n != 1 || got.Steps[0].References[0].IngredientName != "Tomate" {
		t.Fatalf("references = %+v, want a single Tomate reference (Gurke's row must not survive)", got.Steps[0].References)
	}
}

func TestCreateAndLoadRoundTripsTimes(t *testing.T) {
	ctx := context.Background()
	svc, userID := setup(t)
	in := recipe.Input{
		Title: "Teig", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Mehl"}}}},
		Steps: []recipe.Step{
			{Text: "15 Minuten", Times: []recipe.StepTime{{Phrase: "15 Minuten", Seconds: 900}}},
			{Text: "Den Teig 20–25 Minuten ruhen lassen, dann 1 Stunde kühlen.", Times: []recipe.StepTime{
				{Phrase: "20–25 Minuten", Seconds: 1200, MaxSeconds: new(1500)},
				{Phrase: "1 Stunde", Seconds: 3600},
			}},
			{Text: "Servieren."},
		},
	}
	r, err := svc.Create(ctx, userID, in)
	if err != nil {
		t.Fatal(err)
	}
	got, err := svc.ByID(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(got.Steps[1].Times); n != 2 {
		t.Fatalf("step 1 times = %d, want 2", n)
	}
	if tm := got.Steps[1].Times[0]; tm.Phrase != "20–25 Minuten" || tm.Seconds != 1200 || tm.MaxSeconds == nil || *tm.MaxSeconds != 1500 {
		t.Errorf("step 1 time 0 = %+v", tm)
	}
	if tm := got.Steps[1].Times[1]; tm.MaxSeconds != nil {
		t.Errorf("single duration came back with maxSeconds %d", *tm.MaxSeconds)
	}
	if got.Steps[2].Times == nil {
		t.Error("times is nil, want an empty list")
	}
}

func TestCreateAnnouncedFlagsRecipe(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	q := sqlc.New(testConns[t])
	fx := loadFixtures(t)
	announced, err := svc.CreateAnnounced(ctx, uid, fx[0])
	if err != nil {
		t.Fatal(err)
	}
	quiet, err := svc.Create(ctx, uid, fx[1])
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		id   string
		want bool
	}{{announced.ID, true}, {quiet.ID, false}} {
		row, err := q.GetRecipe(ctx, c.id)
		if err != nil {
			t.Fatal(err)
		}
		if row.AnnouncePending != c.want {
			t.Errorf("recipe %s: announce_pending = %v, want %v", row.Title, row.AnnouncePending, c.want)
		}
	}
}

func TestCountsAndLastTitleByCreator(t *testing.T) {
	svc, uid := setup(t)
	ctx := context.Background()
	in := loadFixtures(t)[0]
	for _, title := range []string{"First", "Second"} {
		in.Title = title
		if _, err := svc.Create(ctx, uid, in); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := svc.CountsByCreator(ctx)
	if err != nil || counts[uid] != 2 {
		t.Fatalf("counts = %v, %v", counts, err)
	}
	titles, err := svc.LastTitlesByCreator(ctx)
	if err != nil || titles[uid] != "Second" {
		t.Fatalf("titles = %v, %v", titles, err)
	}
}

func TestLatestByCreator(t *testing.T) {
	svc, uid := setup(t)
	ctx := context.Background()
	in := loadFixtures(t)[0]
	var older recipe.Recipe
	for i, title := range []string{"One", "Two", "Three", "Four", "Five"} {
		in.Title = title
		r, err := svc.Create(ctx, uid, in)
		if err != nil {
			t.Fatal(err)
		}
		if i == 1 {
			older = r
		}
	}
	// Editing an older one must not move it: newest means created, not changed.
	in.Title = "Two edited"
	if _, err := svc.Update(ctx, older.ID, adminActor(uid), in); err != nil {
		t.Fatal(err)
	}
	// "Two edited" gets a cover with a focus point; the others have none.
	q := sqlc.New(testConns[t])
	if _, err := q.InsertImage(ctx, sqlc.InsertImageParams{
		ID: "img-a", RecipeID: older.ID, Filename: "img-a.jpg",
		Width: 1200, Height: 1600, SizeBytes: 1000, CreatedAt: db.FormatTime(time.Now()),
	}); err != nil {
		t.Fatal(err)
	}
	cover := "img-a"
	if err := q.SetRecipeCover(ctx, sqlc.SetRecipeCoverParams{CoverImageID: &cover, UpdatedBy: uid, UpdatedAt: db.FormatTime(time.Now()), ID: older.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.UpdateImageFocus(ctx, sqlc.UpdateImageFocusParams{FocusX: 0.25, FocusY: 0.75, RecipeID: older.ID, ID: cover}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.LatestByCreator(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var titles []string
	for _, r := range got[uid] {
		titles = append(titles, r.Title)
		if r.ID == "" || r.Slug == "" {
			t.Fatalf("recipe without id or slug: %+v", r)
		}
		if r.ID == older.ID {
			if r.CoverWidth == nil || *r.CoverWidth != 1200 || r.CoverHeight == nil || *r.CoverHeight != 1600 || r.CoverFocus.V == nil || *r.CoverFocus.V != (recipe.ImageFocus{X: 0.25, Y: 0.75}) {
				t.Fatalf("cover of %s: %v x %v at %+v", r.Title, r.CoverWidth, r.CoverHeight, r.CoverFocus.V)
			}
		} else if r.CoverWidth != nil || r.CoverHeight != nil || r.CoverFocus.V != nil {
			t.Fatalf("%s without cover: %v x %v at %+v", r.Title, r.CoverWidth, r.CoverHeight, r.CoverFocus.V)
		}
	}
	if want := "Five Four Three Two edited"; strings.Join(titles, " ") != want {
		t.Fatalf("latest = %v, want %s", titles, want)
	}
	if len(got) != 1 {
		t.Fatalf("people with recipes = %d, want 1", len(got))
	}
}

// An API or MCP client sending padded or blank optional text gets it stored
// trimmed, and blank as absent, as the editor would send it.
func TestCreateTrimsOptionalText(t *testing.T) {
	ctx := context.Background()
	svc, uid := setup(t)
	blank, unit, note := "  ", " g ", "\t fein "
	in := recipe.Input{
		Title: "Brot", Description: "  Knusprig.  ", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Name: &blank, Ingredients: []recipe.Ingredient{{Name: "Mehl", Unit: &unit, Note: &note}}}},
		Steps:            []recipe.Step{{Text: "Backen."}},
	}
	created, err := svc.Create(ctx, uid, in)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	got, err := svc.ByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("ByID: %v", err)
	}
	g := got.IngredientGroups[0]
	ing := g.Ingredients[0]
	if got.Description != "Knusprig." || g.Name != nil || ing.Unit == nil || *ing.Unit != "g" || ing.Note == nil || *ing.Note != "fein" {
		t.Fatalf("stored description %q, group %v, unit %v, note %v", got.Description, g.Name, ing.Unit, ing.Note)
	}
}
