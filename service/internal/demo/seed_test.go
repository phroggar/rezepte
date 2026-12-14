package demo_test

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/demo"
	"github.com/s-frei/rezepte/service/internal/mealplan"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/settings"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/user"
)

var quiet = slog.New(slog.DiscardHandler)

func TestSeedUploadsEmbeddedPhotos(t *testing.T) {
	t.Parallel()
	cases := []struct {
		locale   user.Locale
		first    string   // the overview's first title
		withSet  string   // a sample with three photos and a landscape cover
		withNone []string // the samples left without a photo
	}{
		{"en", "Shepherd's Pie", "beef-and-ale-stew", []string{"leek-and-potato-soup", "coronation-chicken-sandwiches", "bangers-and-mash", "linseneintopf"}},
		{"de", "Königsberger Klopse", "sauerbraten", []string{"linseneintopf", "kartoffelsalat", "frikadellen", "bangers-and-mash"}},
	}
	for _, c := range cases {
		t.Run(string(c.locale), func(t *testing.T) {
			t.Parallel()
			seedPhotos(t, c.locale, c.first, c.withSet, c.withNone)
		})
	}
}

func seedPhotos(t *testing.T, locale user.Locale, first, withSet string, withNone []string) {
	ctx := context.Background()
	conn := dbtest.Open(t)
	if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	imageDir := filepath.Join(t.TempDir(), "images")

	sum, err := demo.Seed(ctx, conn, imageDir, "demo", nil, locale, time.Now(), quiet)
	if err != nil {
		t.Fatalf("Seed: %v", err)
	}
	// Both sets, each with its photos: 17 German and 13 English recipes.
	if sum.Skipped || sum.Recipes != 30 || sum.Images != 59 {
		t.Fatalf("summary = %+v, want 30 recipes, 59 images, not skipped", sum)
	}

	recipes := recipe.NewService(conn, "")
	r, err := recipes.BySlug(ctx, withSet)
	if err != nil {
		t.Fatalf("%s: %v", withSet, err)
	}
	if len(r.Images) != 3 || r.CoverImageID == nil || *r.CoverImageID != r.Images[0].ID {
		t.Fatalf("%s: %d images, cover %v; want 3 with the first as cover", withSet, len(r.Images), r.CoverImageID)
	}
	if r.Images[0].Width != 1600 {
		t.Fatalf("%s cover is %d px wide, want the embedded 1600", withSet, r.Images[0].Width)
	}
	thumb := filepath.Join(imageDir, r.ID, r.Images[0].ID+"_thumb.jpg")
	if _, err := os.Stat(thumb); err != nil {
		t.Fatalf("thumb variant missing: %v", err)
	}
	for _, slug := range withNone {
		r, err := recipes.BySlug(ctx, slug)
		if err != nil {
			t.Fatalf("%s: %v", slug, err)
		}
		if r.CoverImageID != nil || len(r.Images) != 0 {
			t.Fatalf("%s should have no photo, got %d", slug, len(r.Images))
		}
	}

	// The photos are part of writing a sample, not an edit of it: a sample
	// whose uploads ended in a later second than its create would carry a
	// "Last edited" line in some seeds and not in others.
	for _, id := range sum.RecipeIDs {
		r, err := recipes.ByID(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if !r.UpdatedAt.Equal(r.CreatedAt) || r.UpdatedBy.ID != r.CreatedBy.ID {
			t.Errorf("%s: updated %v by %s, want its creation, %v by %s",
				r.Slug, r.UpdatedAt, r.UpdatedBy.ID, r.CreatedAt, r.CreatedBy.ID)
		}
	}

	page, err := recipes.List(ctx, recipe.ListParams{Page: 1, Limit: 30})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 30 || page.Items[0].Title != first {
		t.Fatalf("overview: total %d, first %q; want 30 and %q first", page.Total, page.Items[0].Title, first)
	}
	// The other language's set follows the whole own one.
	if n := len(sum.RecipeIDs); page.Items[n-1].ID != sum.RecipeIDs[n-1] || slices.Contains(sum.RecipeIDs, page.Items[n].ID) {
		t.Fatalf("overview: item %d %q is not the first of the other set", n, page.Items[n].Title)
	}
}

func TestSeedIsIdempotent(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	imageDir := filepath.Join(t.TempDir(), "images")
	if _, err := demo.Seed(ctx, conn, imageDir, "demo", nil, "de", time.Now(), quiet); err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, imageDir, "demo", nil, "de", time.Now(), quiet) // "de": Count below expects the German fixture count
	if err != nil {
		t.Fatalf("second Seed: %v", err)
	}
	if !sum.Skipped || sum.Recipes != 0 || sum.Images != 0 {
		t.Fatalf("second summary = %+v, want skipped and zero counts", sum)
	}
	if n, _ := recipe.NewService(conn, "").Count(ctx); n != 30 {
		t.Fatalf("recipes after second seed = %d, want 30", n)
	}
}

func TestSeedNeedsAUserAndFallsBackToTheFirst(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	imageDir := filepath.Join(t.TempDir(), "images")
	if _, err := demo.Seed(ctx, conn, imageDir, "demo", nil, "de", time.Now(), quiet); !errors.Is(err, demo.ErrNoUsers) {
		t.Fatalf("Seed without users: err = %v, want ErrNoUsers", err)
	}
	sam, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "sam", Password: "sam-password", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := demo.Seed(ctx, conn, imageDir, "demo", nil, "de", time.Now(), quiet); err != nil { // "de": the slug below is the German fixture's
		t.Fatalf("Seed with fallback owner: %v", err)
	}
	r, err := recipe.NewService(conn, "").BySlug(ctx, "flammkuchen")
	if err != nil {
		t.Fatal(err)
	}
	if r.CreatedBy.ID != sam.ID {
		t.Fatalf("owner = %s, want %s (first user)", r.CreatedBy.ID, sam.ID)
	}
}

// The demo's other members exist so that what one member shows another -
// tasty marks, for now - is on screen from the first start. Each signs in
// with the development-credential password, and the first sample, the
// overview's top card, carries two marks.
func TestSeedMembersMarkTheSamplesTasty(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	if _, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "de", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "de", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}

	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers: %v", err)
	}

	for _, name := range demo.Members {
		u, err := users.Authenticate(ctx, name, name+"1234")
		if err != nil {
			t.Fatalf("sign in as %s: %v", name, err)
		}
		// jonas owns the English set beside the German one and reads English.
		want := user.Locale("de")
		if name == "jonas" {
			want = "en"
		}
		if u.Role != user.RoleUser || u.Locale != want {
			t.Fatalf("%s: role %s, locale %s; want user, %s", name, u.Role, u.Locale, want)
		}
	}
	recipes := recipe.NewService(conn, "")
	top, err := recipes.BySlug(ctx, "koenigsberger-klopse")
	if err != nil {
		t.Fatal(err)
	}
	if top.TastyCount != 2 || len(top.TastyBy) != 2 {
		t.Fatalf("top card: tastyCount %d, tastyBy %v; want 2 marks", top.TastyCount, top.TastyBy)
	}
	var marks int
	if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM tasty`).Scan(&marks); err != nil {
		t.Fatal(err)
	}
	if marks != 6 {
		t.Fatalf("tasty marks = %d, want 6", marks)
	}
}

// With an issuer, jonas is pre-linked to the identity the test Dex issues
// for him (subject checked against a live Dex, see
// TestDexSubjectMatchesLiveDex), so the demo shows "Signs in with …" and
// signs him in through Dex without anyone connecting an account first.
// Without an issuer, OIDC is off and nothing is linked. Calling SeedMembers
// a second time must not error either way, the same idempotence LinkIdentity
// itself gives a repeated link.
func TestSeedMembersLinksJonasToAnIdentityWhenOIDCIsConfigured(t *testing.T) {
	t.Parallel()
	const issuer = "http://localhost:5656/dex"
	const jonasSubject = "CgVqb25hcxIFbG9jYWw" // dexSubject("jonas", "local")

	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	if _, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "en", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "en", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}

	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers without an issuer: %v", err)
	}
	if _, err := users.ByIdentity(ctx, issuer, jonasSubject); !errors.Is(err, user.ErrNotFound) {
		t.Fatalf("ByIdentity without OIDC configured: err = %v, want ErrNotFound", err)
	}

	if err := demo.SeedMembers(ctx, conn, sum, "demo", issuer); err != nil {
		t.Fatalf("SeedMembers with an issuer: %v", err)
	}
	jonas, err := users.ByIdentity(ctx, issuer, jonasSubject)
	if err != nil {
		t.Fatalf("ByIdentity after linking: %v", err)
	}
	if jonas.Username != "jonas" {
		t.Fatalf("identity resolved to %q, want jonas", jonas.Username)
	}

	// A second run over the same identity is the no-op LinkIdentity itself
	// promises, not an error.
	if err := demo.SeedMembers(ctx, conn, sum, "demo", issuer); err != nil {
		t.Fatalf("second SeedMembers with an issuer: %v", err)
	}
}

// An instance that already holds recipes gets no members, and neither marks
// nor links: they belong to the sample data, not to an instance in use.
func TestMembersFollowTheSeed(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	if _, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleSuperadmin}); err != nil {
		t.Fatal(err)
	}
	if _, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", nil, "de", time.Now(), quiet); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "de", quiet)
	if err != nil {
		t.Fatalf("AddMembers on a seeded instance: %v", err)
	}
	if len(members) != 0 {
		t.Fatalf("members on a seeded instance = %v, want none", members)
	}
	if err := demo.SeedMembers(ctx, conn, demo.Summary{Skipped: true}, "demo", ""); err != nil {
		t.Fatalf("SeedMembers after a skipped seed: %v", err)
	}
	if list, _ := users.List(ctx); len(list) != 1 {
		t.Fatalf("users after a skipped seed = %d, want 1", len(list))
	}
	var shares int
	if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM shares`).Scan(&shares); err != nil {
		t.Fatal(err)
	}
	if shares != 0 {
		t.Fatalf("shares after a skipped seed = %d, want none", shares)
	}
}

// Everybody in the demo, the admin included, gets a pantry name in the
// demo's language that differs from their login name and keeps its initial.
func TestMembersAndAdminGetPantryNames(t *testing.T) {
	t.Parallel()
	for locale, want := range map[user.Locale]map[string]string{
		"de": {"demo": "Dattel Dill", "mila": "Mila Majoran", "jonas": "Jonas Zimt"},
		"en": {"demo": "Damson Dill", "mila": "Mila Marjoram", "jonas": "Jonas Cinnamon"},
	} {
		t.Run(string(locale), func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			conn := dbtest.Open(t)
			users := user.NewService(conn, "")
			if err := users.EnsureSuperadmin(ctx, demo.AdminUser, demo.AdminPassword); err != nil {
				t.Fatal(err)
			}
			if _, err := demo.AddMembers(ctx, conn, locale, quiet); err != nil {
				t.Fatal(err)
			}
			list, err := users.List(ctx)
			if err != nil {
				t.Fatal(err)
			}
			got := map[string]string{}
			for _, u := range list {
				got[u.Username] = u.DisplayName
			}
			for username, name := range want {
				if got[username] != name {
					t.Errorf("display name of %s = %q, want %q", username, got[username], name)
				}
			}
		})
	}
}

// A member name somebody already took is left to them: that account gets no
// password, recipes or marks from the demo.
func TestMembersLeaveATakenNameAlone(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	if _, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	taken, err := users.Create(ctx, user.CreateParams{Username: demo.Members[0], Password: "their-own-pw", Role: user.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "de", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "de", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers with a taken name: %v", err)
	}
	if _, err := users.Authenticate(ctx, taken.Username, "their-own-pw"); err != nil {
		t.Fatalf("the existing %s lost their password: %v", taken.Username, err)
	}
	for table, column := range map[string]string{"tasty": "user_id", "recipes": "created_by"} {
		var theirs int
		if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+table+` WHERE `+column+` = ?`, taken.ID).Scan(&theirs); err != nil {
			t.Fatal(err)
		}
		if theirs != 0 {
			t.Fatalf("the existing %s got %d %s rows, want none", taken.Username, theirs, table)
		}
	}
}

// TestMembersWriteSomeSamples: Jonas and Mila each wrote two samples, none
// of them one they mark tasty, and Mila locked one of hers; the first sample
// stays the admin's.
func TestMembersWriteSomeSamples(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleSuperadmin}); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "en", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "en", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatal(err)
	}

	perAuthor := map[string]int{}
	rows, err := conn.QueryContext(ctx, `SELECT u.username, COUNT(*) FROM recipes r JOIN users u ON u.id = r.created_by GROUP BY u.username`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var name string
		var n int
		if err := rows.Scan(&name, &n); err != nil {
			t.Fatal(err)
		}
		perAuthor[name] = n
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	// Of the 13 English samples Jonas and Mila wrote two each; Mila also owns
	// the 17 German ones the English demo shows below them.
	if perAuthor["demo"] != 9 || perAuthor["jonas"] != 2 || perAuthor["mila"] != 19 {
		t.Fatalf("recipes per author = %v, want demo 9, jonas 2, mila 19", perAuthor)
	}
	var ownMarks int
	if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM tasty t JOIN recipes r ON r.id = t.recipe_id WHERE r.created_by = t.user_id`).Scan(&ownMarks); err != nil {
		t.Fatal(err)
	}
	if ownMarks != 0 {
		t.Fatalf("members marked %d of their own recipes tasty, want none", ownMarks)
	}

	recipes := recipe.NewService(conn, "")
	first, err := recipes.BySlug(ctx, "shepherd-s-pie")
	if err != nil {
		t.Fatal(err)
	}
	if first.CreatedBy.Username != "demo" {
		t.Fatalf("first sample written by %q, want demo", first.CreatedBy.Username)
	}
	locked, err := recipes.BySlug(ctx, "bangers-and-mash")
	if err != nil {
		t.Fatal(err)
	}
	if locked.CreatedBy.Username != "mila" || locked.EditPolicy != recipe.PolicyLocked {
		t.Fatalf("Bangers and Mash: by %q, policy %q; want mila, locked", locked.CreatedBy.Username, locked.EditPolicy)
	}
}

// TestSeedMembersShareSamples: with the instance owner as its admin, the demo
// gives the admin and each member links of their own, none to the first
// sample, which the documentation photographs - and leaves public sharing
// off, as every instance starts, so the links start out paused.
func TestSeedMembersShareSamples(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	if _, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleSuperadmin}); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "en", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "en", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers: %v", err)
	}

	st, err := settings.NewService(conn).Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if st.PublicShares || st.PublicShareDefaultDays == nil || *st.PublicShareDefaultDays != 7 ||
		st.PublicShareMaxDays == nil || *st.PublicShareMaxDays != 30 {
		t.Fatalf("settings = %+v, want sharing off, 7 days by default, 30 at most", st)
	}
	perUser := map[string]int{}
	rows, err := conn.QueryContext(ctx, `SELECT u.username, s.recipe_id FROM shares s JOIN users u ON u.id = s.created_by`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var name, recipeID string
		if err := rows.Scan(&name, &recipeID); err != nil {
			t.Fatal(err)
		}
		if recipeID == sum.RecipeIDs[0] {
			t.Errorf("%s shares the first sample, which the documentation photographs", name)
		}
		perUser[name]++
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if perUser["demo"] != 1 || perUser["mila"] != 2 || perUser["jonas"] != 2 {
		t.Fatalf("links per user = %v, want demo 1, mila 2, jonas 2", perUser)
	}
}

// TestAddMembersInvitesOneWithoutAPassword: the demo's extra member has no
// password, no email and an open setup link, so the people list shows an
// account someone can still claim; the admin and the other members each get
// a confirmed sample email.
func TestAddMembersInvitesOneWithoutAPassword(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	admin, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleSuperadmin})
	if err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "en", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "en", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers: %v", err)
	}

	var invited user.User
	for _, m := range members {
		if m.Username == demo.Invited {
			invited = m
			continue
		}
		if m.Email != m.Username+"@example.com" || !m.EmailVerified {
			t.Fatalf("%s: email %q verified %v; want a confirmed %s@example.com", m.Username, m.Email, m.EmailVerified, m.Username)
		}
	}
	if invited.ID == "" {
		t.Fatalf("members = %v, want %s among them", members, demo.Invited)
	}
	got, err := users.ByID(ctx, invited.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.HasPassword {
		t.Fatalf("%s has a password, want none", demo.Invited)
	}
	if got.Email != "" {
		t.Fatalf("%s: email %q, want none", demo.Invited, got.Email)
	}
	owner, err := users.ByID(ctx, admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	if owner.Email != "demo@example.com" || !owner.EmailVerified {
		t.Fatalf("admin: email %q verified %v; want a confirmed demo@example.com", owner.Email, owner.EmailVerified)
	}

	// Issuing the same user's link a second time stays a no-op rather than
	// an error: ReplaceSetupLink upserts on the invited user's id. A real
	// second --demo run never reaches this - Seed's own idempotence
	// (TestSeedIsIdempotent) stops seedDemo short of a second SeedMembers -
	// but SeedMembers's own call to IssueSetupLink should not depend on that
	// guard to stay safe.
	if _, err := auth.NewService(conn, users).IssueSetupLink(ctx, admin, invited.ID); err != nil {
		t.Fatalf("second IssueSetupLink: %v", err)
	}
}

// TestSeedMembersLeaveSharingOffUnderAnotherAdmin: sharing is the owner's
// switch, so an admin who is not the owner gets members but no links.
func TestSeedMembersLeaveSharingOffUnderAnotherAdmin(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "en", quiet)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "en", time.Now(), quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers: %v", err)
	}
	var n int
	if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM shares`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("shares = %d, want none", n)
	}
}

// TestSeedMembersWriteTheKitchenDiary: the admin has unseen entries on their
// own samples 0 and 3 and on Jonas's sample 1 (where they asked and he
// answered), none on Mila's sample 2, and the entries are in the locale and
// dated back from the reference time.
func TestSeedMembersWriteTheKitchenDiary(t *testing.T) {
	t.Parallel()
	const locale user.Locale = "de"
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	admin, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleSuperadmin, Locale: locale})
	if err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, locale, quiet)
	if err != nil {
		t.Fatal(err)
	}
	// The screenshot task's frozen clock: samples and entries are dated from it.
	ref := time.Date(2026, 9, 17, 10, 30, 0, 0, time.UTC)
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, locale, ref, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatal(err)
	}
	recipes := recipe.NewService(conn, "")
	cards, err := recipes.List(ctx, recipe.ListParams{UserID: admin.ID, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	dot := map[string]bool{}
	for _, c := range cards.Items {
		dot[c.ID] = c.NewComments
	}
	for i, want := range map[int]bool{0: true, 1: true, 2: false, 3: true} {
		if got := dot[sum.RecipeIDs[i]]; got != want {
			t.Errorf("sample %d: NewComments = %v, want %v", i, got, want)
		}
	}
	first, err := recipes.ByID(ctx, sum.RecipeIDs[0])
	if err != nil {
		t.Fatal(err)
	}
	if stamp := ref.Add(-7 * 24 * time.Hour); !first.CreatedAt.Equal(stamp) || !first.UpdatedAt.Equal(stamp) {
		t.Errorf("sample 0 stamped %v / %v, want a week before the reference, %v", first.CreatedAt, first.UpdatedAt, stamp)
	}
	for i, id := range sum.RecipeIDs {
		r, err := recipes.ByID(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		list, err := recipes.Comments(ctx, admin, id)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range list {
			if c.CreatedAt.Before(r.CreatedAt) {
				t.Errorf("sample %d: entry at %v predates the recipe, %v", i, c.CreatedAt, r.CreatedAt)
			}
		}
	}
	entries, err := recipes.Comments(ctx, admin, sum.RecipeIDs[0])
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) < 2 || !strings.Contains(entries[0].Body, "Kartoffeln") {
		t.Fatalf("entries on sample 0 = %+v", entries)
	}
	if got, want := entries[len(entries)-1].CreatedAt, ref.Add(-14*time.Hour-45*time.Minute); !got.Equal(want) {
		t.Errorf("newest entry on sample 0 at %v, want %v (14h45m before the reference)", got, want)
	}
	// Jonas's last entry on sample 0 carries one of the sample's photos, and
	// attaching it left the recipe's updated_at at the seed's fixed time.
	if got := entries[len(entries)-1].Images; len(got) != 1 {
		t.Errorf("newest entry on sample 0 has %d photos, want 1", len(got))
	}
	if stamp := ref.Add(-7 * 24 * time.Hour); !first.UpdatedAt.Equal(stamp) {
		t.Errorf("sample 0 updated at %v after the diary, want %v", first.UpdatedAt, stamp)
	}
	for i, c := range entries[:len(entries)-1] {
		if len(c.Images) != 0 {
			t.Errorf("entry %d on sample 0 has photos", i)
		}
	}
}

// The admin holds three API tokens from the first start, so the API page's
// key tags show a running, an open-ended and an expired lifetime rather than
// the empty list - each in the demo's language and dated from the reference
// time.
func TestSeedMembersIssuesTheAdminsTokens(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	if _, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin, Locale: "de"}); err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "de", quiet)
	// Dated from the reference time, as the screenshot run's are, not from now.
	ref := time.Date(2026, 9, 17, 10, 30, 0, 0, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "de", ref, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers: %v", err)
	}

	tokens, err := auth.NewTokenService(conn, users).List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(tokens) != 3 {
		t.Fatalf("tokens = %d, want 3", len(tokens))
	}
	var expired, open, used int
	for _, tok := range tokens {
		if tok.OwnerUsername != "demo" {
			t.Errorf("%s issued by %s, want demo", tok.Name, tok.OwnerUsername)
		}
		switch {
		case tok.ExpiresAt == nil:
			open++
		case tok.ExpiresAt.Before(ref):
			expired++
		}
		if tok.LastUsedAt != nil {
			used++
		}
	}
	if expired != 1 || open != 1 || used != 2 {
		t.Fatalf("expired %d, open %d, used %d; want 1, 1, 2", expired, open, used)
	}
	if tokens[0].Name != "Claude Code am Laptop" && tokens[1].Name != "Claude Code am Laptop" && tokens[2].Name != "Claude Code am Laptop" {
		t.Fatalf("no German token name in %+v", tokens)
	}
}

func TestSeedMembersWriteShoppingLists(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	admin, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin, Locale: "de"})
	if err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "de", quiet)
	if err != nil {
		t.Fatal(err)
	}
	ref := time.Date(2026, 9, 17, 10, 30, 0, 0, time.UTC)
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "de", ref, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatalf("SeedMembers: %v", err)
	}

	lists := shopping.NewService(conn)
	mine, err := lists.Lists(ctx, admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(mine) != 3 || mine[0].Name != "Wocheneinkauf" || mine[1].Name != "Sonntagsessen" || mine[2].Name != "Markt Samstag" {
		t.Fatalf("admin's lists = %+v, want Wocheneinkauf, Sonntagsessen, Markt Samstag", mine)
	}
	if !mine[0].UpdatedAt.Before(ref) {
		t.Errorf("Wocheneinkauf changed at %v, want before %v", mine[0].UpdatedAt, ref)
	}
	weekly, err := lists.Get(ctx, admin.ID, mine[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	var titles []string
	for _, e := range weekly.Entries {
		if e.PlanDay != nil { // a block from the meal plan, see TestSeedPlans
			continue
		}
		titles = append(titles, e.Title)
		if e.Servings != 4 {
			t.Errorf("%s at %d servings, want 4", e.Title, e.Servings)
		}
	}
	if strings.Join(titles, ", ") != "Flammkuchen" {
		t.Errorf("entries = %v", titles)
	}
	free, checked := 0, map[string]bool{}
	for _, i := range weekly.Items {
		if i.EntryID == nil {
			free++
		}
		if i.Checked {
			checked[i.NameKey] = true
		}
	}
	if free != 3 || len(checked) != 3 {
		t.Errorf("%d free items, checked names %v; want 3 and 3", free, checked)
	}
	if len(weekly.Members) != 1 || weekly.Members[0].DisplayName != "Mila Majoran" || mine[0].UpdatedBy.V == nil || mine[0].UpdatedBy.V.DisplayName != "Mila Majoran" {
		t.Errorf("Wocheneinkauf members %+v, updated by %+v; want Mila, who added Haferflocken", weekly.Members, mine[0].UpdatedBy)
	}
	invites, err := lists.Invitations(ctx, admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(invites) != 1 || invites[0].ListName != "Grillfest" {
		t.Errorf("admin's invitations = %+v, want Grillfest", invites)
	}
	market, err := lists.Get(ctx, admin.ID, mine[2].ID)
	if err != nil {
		t.Fatal(err)
	}
	free = 0
	for _, i := range market.Items {
		if i.EntryID == nil {
			free++
		}
	}
	planned := 0
	for _, e := range market.Entries {
		if e.PlanID != nil {
			planned++
		}
	}
	if free != 4 || planned != len(market.Entries) {
		t.Errorf("Markt Samstag: %d free items, %d of %d entries planned; want 4 free items and only planned blocks", free, planned, len(market.Entries))
	}
	counts, err := lists.CountsByCreator(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range members {
		if want := map[string]int{"mila": 1, "jonas": 1}[m.Username]; counts[m.ID] != want {
			t.Errorf("%s has %d lists, want %d", m.Username, counts[m.ID], want)
		}
	}
}

func TestSeedLinksATechniquePhotoToItsStep(t *testing.T) {
	t.Parallel()
	cases := []struct {
		locale       user.Locale
		slug, phrase string
		step         int
	}{
		{"de", "kaesespaetzle", "vom Brett ins kochende Salzwasser schaben", 1},
		{"en", "sausage-rolls", "brush the tops", 3},
	}
	for _, c := range cases {
		t.Run(string(c.locale), func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			conn := dbtest.Open(t)
			if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
				t.Fatal(err)
			}
			if _, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", nil, c.locale, time.Now(), quiet); err != nil {
				t.Fatal(err)
			}
			r, err := recipe.NewService(conn, "").BySlug(ctx, c.slug)
			if err != nil {
				t.Fatal(err)
			}
			if p := r.Steps[c.step].Photos; len(r.Images) != 3 || len(p) != 1 || p[0].Phrase != c.phrase || p[0].ImageID != r.Images[2].ID {
				t.Fatalf("step %d photos = %+v, images = %+v", c.step, p, r.Images)
			}
		})
	}
}

// TestSeedPlans pins the meal plans and their links to the lists: the
// admin's personal plan, the shared household (Mila a member, Jonas still
// invited), Mila's holiday plan shared with the admin, the admin's office
// lunch with nothing this week, Jonas's barbecue invitation; the weekly
// shop fed by two plans and a hand-added recipe, Thursday's meal on two
// lists, the household on three, and "Geplant von Mila" on Mila's list.
func TestSeedPlans(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	admin, err := users.Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin, Locale: "de"})
	if err != nil {
		t.Fatal(err)
	}
	members, err := demo.AddMembers(ctx, conn, "de", quiet)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC) // a Wednesday
	sum, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", members, "de", now, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if err := demo.SeedMembers(ctx, conn, sum, "demo", ""); err != nil {
		t.Fatal(err)
	}
	plans := mealplan.NewService(conn, shopping.NewService(conn))
	plans.SetClock(func() time.Time { return now })
	id := map[string]string{}
	for _, m := range members {
		id[m.Username] = m.ID
	}

	week, invs, err := plans.PlansWeek(ctx, admin.ID, "2026-11-16", "2026-11-22")
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]mealplan.WeekPlan{}
	for _, p := range week {
		if p.Name != nil {
			byName[*p.Name] = p
		}
	}
	if len(week) != 4 || !week[0].Personal || len(byName) != 3 {
		t.Fatalf("admin plans = %+v, want Mein Plan, Haushalt, Ferien im Tessin, Büro-Mittag", week)
	}
	house, holiday, office := byName["Haushalt"], byName["Ferien im Tessin"], byName["Büro-Mittag"]
	if len(house.Members) != 1 || len(house.Entries) < 7 {
		t.Fatalf("household = %+v", house)
	}
	if len(house.Lists) != 3 {
		t.Errorf("household feeds %+v, want three lists", house.Lists)
	}
	if holiday.Owner.ID != id["mila"] || len(holiday.Entries) != 2 || holiday.Unlisted != 2 || len(holiday.Lists) != 0 {
		t.Errorf("holiday plan = %+v, want Mila's with two meals on no list", holiday)
	}
	if len(office.Entries) != 0 {
		t.Errorf("office lunch = %+v, want nothing this week", office)
	}
	if len(invs) != 1 || invs[0].Name == nil || *invs[0].Name != "Grillsaison" {
		t.Errorf("admin invitations = %+v, want Grillsaison", invs)
	}
	full, err := plans.Get(ctx, admin.ID, house.ID, "2026-11-09", "2026-11-22")
	if err != nil || len(full.Entries) < 10 {
		t.Fatalf("household = %d entries, %v", len(full.Entries), err)
	}
	twice := 0
	for _, e := range full.Entries {
		if len(e.Lists) == 2 {
			twice++
		}
	}
	if twice != 1 {
		t.Errorf("%d household entries on two lists, want Thursday's", twice)
	}
	if st, _ := plans.Staples(ctx, admin.ID, house.ID); len(st) != 3 {
		t.Fatalf("staples = %+v", st)
	}
	if milas, _, err := plans.Plans(ctx, id["mila"]); err != nil || len(milas) != 3 {
		t.Fatalf("mila plans = %+v, %v", milas, err)
	}
	if _, inv, err := plans.Plans(ctx, id["jonas"]); err != nil || len(inv) != 1 || inv[0].Name == nil || *inv[0].Name != "Haushalt" {
		t.Fatalf("jonas invitations = %+v, %v", inv, err)
	}

	lists := shopping.NewService(conn)
	all, _ := lists.Lists(ctx, admin.ID)
	read := func(name string) shopping.List {
		t.Helper()
		for _, s := range all {
			if s.Name == name {
				l, err := lists.Get(ctx, admin.ID, s.ID)
				if err != nil {
					t.Fatal(err)
				}
				return l
			}
		}
		t.Fatalf("no list %q", name)
		return shopping.List{}
	}
	from := map[string]int{}
	byHand := 0
	for _, e := range read("Wocheneinkauf").Entries {
		switch {
		case e.PlanID == nil:
			byHand++
		case !e.PlanMember:
			t.Errorf("Wocheneinkauf block %+v from a plan the admin is not in", e)
		case e.PlanPersonal:
			from["Mein Plan"]++
		case e.PlanName != nil:
			from[*e.PlanName]++
		}
	}
	if from["Mein Plan"] == 0 || from["Haushalt"] == 0 || len(from) != 2 || byHand != 1 {
		t.Errorf("Wocheneinkauf: %v from plans, %d by hand; want Mein Plan and Haushalt and one by hand", from, byHand)
	}
	foreign := 0
	for _, e := range read("Sonntagsessen").Entries {
		if e.PlanID != nil && !e.PlanMember {
			if e.PlanName != nil || e.PlanPersonal || e.PlanAddedBy.V == nil || e.PlanAddedBy.V.DisplayName != "Mila Majoran" {
				t.Errorf("foreign block %+v, want added by Mila", e)
			}
			foreign++
		}
	}
	if foreign != 1 {
		t.Errorf("Sonntagsessen: %d blocks from a plan the admin is not in, want Mila's own", foreign)
	}
}

func TestSeedSetsSampleFocus(t *testing.T) {
	t.Parallel()
	cases := []struct {
		locale user.Locale
		slug   string
		focus  recipe.ImageFocus
	}{
		{"de", "spargel-mit-kratzete-und-schinken", recipe.ImageFocus{X: 0.5, Y: 0.57}},
		{"en", "eton-mess", recipe.ImageFocus{X: 0.46, Y: 0.64}},
	}
	for _, c := range cases {
		t.Run(string(c.locale), func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			conn := dbtest.Open(t)
			if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
				t.Fatal(err)
			}
			if _, err := demo.Seed(ctx, conn, filepath.Join(t.TempDir(), "images"), "demo", nil, c.locale, time.Now(), quiet); err != nil {
				t.Fatalf("Seed: %v", err)
			}
			recipes := recipe.NewService(conn, "")
			r, err := recipes.BySlug(ctx, c.slug)
			if err != nil {
				t.Fatal(err)
			}
			// The cover's dish sits off center in its upright photo; the seed keeps it in view.
			if got := r.Images[0].Focus; got != c.focus {
				t.Errorf("%s cover focus = %+v, want %+v", c.slug, got, c.focus)
			}
			// Setting it is part of writing the sample, not an edit.
			if r.UpdatedBy.ID != r.CreatedBy.ID || !r.UpdatedAt.Equal(r.CreatedAt) {
				t.Errorf("%s: updated %v by %s, want its creation stamp", c.slug, r.UpdatedAt, r.UpdatedBy.ID)
			}
		})
	}
}
