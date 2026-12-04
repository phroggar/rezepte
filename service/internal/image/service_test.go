package image_test

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	stdimage "image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/user"
)

type env struct {
	images  *image.Service
	recipes *recipe.Service
	conn    *sql.DB
	dir     string
	owner   string
	recipe  recipe.Recipe
}

func setup(t *testing.T) env {
	t.Helper()
	ctx := context.Background()
	conn := dbtest.Open(t)
	u, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "sam", Password: "pw", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	recipes := recipe.NewService(conn, dir)
	r, err := recipes.Create(ctx, u.ID, recipe.Input{
		Title: "Testrezept", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Salz"}}}},
		Steps:            []recipe.Step{{Text: "Salzen."}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return env{images: image.NewService(conn, dir), recipes: recipes, conn: conn, dir: dir, owner: u.ID, recipe: r}
}

func adminOf(e env) user.User { return user.User{ID: e.owner, Role: user.RoleAdmin} }

// createUser adds a second user to e's database, for the tests that need
// an editor who is not the recipe's author.
func createUser(t *testing.T, e env, username string) string {
	t.Helper()
	u, err := user.NewService(e.conn, "").Create(context.Background(), user.CreateParams{Username: username, Password: "pw", Role: user.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	return u.ID
}

// pngBytes renders a w×h PNG in a flat color.
func pngBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := stdimage.NewNRGBA(stdimage.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.NRGBA{180, 90, 30, 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func upload(t *testing.T, e env, w, h int) recipe.Image {
	t.Helper()
	img, err := e.images.Upload(context.Background(), e.recipe.ID, adminOf(e), bytes.NewReader(pngBytes(t, w, h)))
	if err != nil {
		t.Fatalf("upload %dx%d: %v", w, h, err)
	}
	return img
}

func TestUploadWritesVariantsAndSetsFirstCover(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	first := upload(t, e, 3000, 2000)
	if first.Width != 2400 || first.Height != 1600 || first.Position != 0 || first.ID == "" {
		t.Fatalf("first = %+v", first)
	}
	for _, name := range []string{first.ID + ".jpg", first.ID + "_detail.jpg", first.ID + "_thumb.jpg"} {
		if _, err := os.Stat(filepath.Join(e.dir, e.recipe.ID, name)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	// The photo reports the disk space of its variants and when it came.
	var disk int64
	for _, name := range []string{first.ID + ".jpg", first.ID + "_detail.jpg", first.ID + "_thumb.jpg"} {
		info, err := os.Stat(filepath.Join(e.dir, e.recipe.ID, name))
		if err != nil {
			t.Fatal(err)
		}
		disk += info.Size()
	}
	if first.SizeBytes != disk || first.CreatedAt.IsZero() || time.Since(first.CreatedAt) > time.Minute {
		t.Fatalf("sizeBytes = %d (files %d), createdAt = %v", first.SizeBytes, disk, first.CreatedAt)
	}
	second := upload(t, e, 640, 480)
	if second.Position != 1 || second.Width != 640 {
		t.Fatalf("second = %+v", second)
	}
	r, err := e.recipes.ByID(ctx, e.recipe.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r.CoverImageID == nil || *r.CoverImageID != first.ID {
		t.Fatalf("cover = %v, want first upload", r.CoverImageID)
	}
	if len(r.Images) != 2 || r.Images[1].ID != second.ID {
		t.Fatalf("images = %+v", r.Images)
	}
	if !r.UpdatedAt.After(e.recipe.UpdatedAt) && !r.UpdatedAt.Equal(e.recipe.UpdatedAt) {
		t.Fatalf("updatedAt went backwards: %v < %v", r.UpdatedAt, e.recipe.UpdatedAt)
	}
}

func TestUploadErrors(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	if _, err := e.images.Upload(ctx, "missing", adminOf(e), bytes.NewReader(pngBytes(t, 64, 64))); !errors.Is(err, image.ErrNotFound) {
		t.Fatalf("unknown recipe: %v", err)
	}
	if entries, _ := os.ReadDir(e.dir); len(entries) != 0 {
		t.Fatalf("unknown recipe must write nothing, got %d entries", len(entries))
	}
	if _, err := e.images.Upload(ctx, e.recipe.ID, adminOf(e), bytes.NewReader([]byte("not an image"))); !errors.Is(err, image.ErrUnsupported) {
		t.Fatalf("garbage: %v", err)
	}
	if _, err := e.images.Upload(ctx, e.recipe.ID, adminOf(e), bytes.NewReader(pngBytes(t, 32, 64))); !errors.Is(err, image.ErrInvalid) {
		t.Fatalf("too small: %v", err)
	}
	for range 20 {
		upload(t, e, 64, 64)
	}
	if _, err := e.images.Upload(ctx, e.recipe.ID, adminOf(e), bytes.NewReader(pngBytes(t, 64, 64))); !errors.Is(err, image.ErrTooMany) {
		t.Fatalf("21st: %v", err)
	}
	if entries, _ := os.ReadDir(filepath.Join(e.dir, e.recipe.ID)); len(entries) != 60 {
		t.Fatalf("%d files, want 60 (rejected upload must not leave files)", len(entries))
	}
}

func TestDeletePromotesNextCoverAndCompactsPositions(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b, c := upload(t, e, 64, 64), upload(t, e, 64, 64), upload(t, e, 64, 64)
	if err := e.images.Delete(ctx, e.recipe.ID, a.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	r, _ := e.recipes.ByID(ctx, e.recipe.ID)
	if r.CoverImageID == nil || *r.CoverImageID != b.ID {
		t.Fatalf("cover after deleting cover = %v, want %s", r.CoverImageID, b.ID)
	}
	if len(r.Images) != 2 || r.Images[0].Position != 0 || r.Images[1].Position != 1 || r.Images[1].ID != c.ID {
		t.Fatalf("images = %+v", r.Images)
	}
	if _, err := os.Stat(filepath.Join(e.dir, e.recipe.ID, a.ID+"_thumb.jpg")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("files of deleted image remain: %v", err)
	}
	// Deleting a non-cover keeps the cover.
	if err := e.images.Delete(ctx, e.recipe.ID, c.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	r, _ = e.recipes.ByID(ctx, e.recipe.ID)
	if *r.CoverImageID != b.ID {
		t.Fatalf("cover changed to %s", *r.CoverImageID)
	}
	if err := e.images.Delete(ctx, e.recipe.ID, b.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	r, _ = e.recipes.ByID(ctx, e.recipe.ID)
	if r.CoverImageID != nil || len(r.Images) != 0 {
		t.Fatalf("after last delete: cover=%v images=%d", r.CoverImageID, len(r.Images))
	}
	if err := e.images.Delete(ctx, e.recipe.ID, b.ID, adminOf(e)); !errors.Is(err, image.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	// A fresh upload onto a coverless recipe becomes the cover again.
	d := upload(t, e, 64, 64)
	r, _ = e.recipes.ByID(ctx, e.recipe.ID)
	if r.CoverImageID == nil || *r.CoverImageID != d.ID || d.Position != 0 {
		t.Fatalf("re-upload: cover=%v pos=%d", r.CoverImageID, d.Position)
	}
}

func TestReorderRequiresExactPermutation(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b, c := upload(t, e, 64, 64), upload(t, e, 64, 64), upload(t, e, 64, 64)
	got, err := e.images.Reorder(ctx, e.recipe.ID, adminOf(e), []string{c.ID, a.ID, b.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got[0].ID != c.ID || got[0].Position != 0 || got[1].ID != a.ID || got[2].ID != b.ID || got[2].Position != 2 {
		t.Fatalf("reordered = %+v", got)
	}
	bad := [][]string{
		{a.ID, b.ID},             // missing one
		{a.ID, b.ID, c.ID, c.ID}, // duplicate
		{a.ID, b.ID, "nope"},     // foreign id
		{a.ID, a.ID, b.ID},       // duplicate with right length
	}
	for _, ids := range bad {
		if _, err := e.images.Reorder(ctx, e.recipe.ID, adminOf(e), ids); !errors.Is(err, image.ErrBadOrder) {
			t.Errorf("%v: err = %v, want ErrBadOrder", ids, err)
		}
	}
	if _, err := e.images.Reorder(ctx, "missing", adminOf(e), []string{}); !errors.Is(err, image.ErrNotFound) {
		t.Fatalf("unknown recipe: %v", err)
	}
}

func TestSetCover(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b := upload(t, e, 64, 64), upload(t, e, 64, 64)
	if err := e.images.SetCover(ctx, e.recipe.ID, b.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	r, _ := e.recipes.ByID(ctx, e.recipe.ID)
	if *r.CoverImageID != b.ID {
		t.Fatalf("cover = %s, want %s", *r.CoverImageID, b.ID)
	}
	if err := e.images.SetCover(ctx, e.recipe.ID, "nope", adminOf(e)); !errors.Is(err, image.ErrNotFound) {
		t.Fatalf("foreign image: %v", err)
	}
	if err := e.images.SetCover(ctx, "missing", a.ID, adminOf(e)); !errors.Is(err, image.ErrNotFound) {
		t.Fatalf("unknown recipe: %v", err)
	}
}

func TestOpenValidatesVariantAndIds(t *testing.T) {
	e := setup(t)
	a := upload(t, e, 64, 64)
	for _, v := range []string{"thumb", "detail", "original"} {
		f, err := e.images.Open(e.recipe.ID, a.ID, v)
		if err != nil {
			t.Fatalf("%s: %v", v, err)
		}
		if _, err := jpeg.DecodeConfig(f); err != nil {
			t.Fatalf("%s: not a jpeg: %v", v, err)
		}
		_ = f.Close()
	}
	for _, c := range [][3]string{
		{e.recipe.ID, a.ID, "large"},
		{e.recipe.ID, "nope", "thumb"},
		{"..", a.ID, "thumb"},
		{e.recipe.ID, "../" + a.ID, "thumb"},
	} {
		if _, err := e.images.Open(c[0], c[1], c[2]); !errors.Is(err, image.ErrNotFound) {
			t.Errorf("%v: err = %v, want ErrNotFound", c, err)
		}
	}
}

// Every image operation moves recipes.updated_at, so every one of them has
// to move recipes.updated_by with it - otherwise the detail page credits
// the last person to edit the text for a photo somebody else added.
func TestImageOperationsRecordTheEditor(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	editor := createUser(t, e, "mara")

	cases := []struct {
		name string
		run  func(t *testing.T, first, second recipe.Image)
	}{
		{"upload", func(t *testing.T, _, _ recipe.Image) {
			if _, err := e.images.Upload(ctx, e.recipe.ID, user.User{ID: editor, Role: user.RoleAdmin}, bytes.NewReader(pngBytes(t, 400, 300))); err != nil {
				t.Fatalf("Upload: %v", err)
			}
		}},
		{"delete", func(t *testing.T, _, second recipe.Image) {
			if err := e.images.Delete(ctx, e.recipe.ID, second.ID, user.User{ID: editor, Role: user.RoleAdmin}); err != nil {
				t.Fatalf("Delete: %v", err)
			}
		}},
		{"reorder", func(t *testing.T, first, second recipe.Image) {
			if _, err := e.images.Reorder(ctx, e.recipe.ID, user.User{ID: editor, Role: user.RoleAdmin}, []string{second.ID, first.ID}); err != nil {
				t.Fatalf("Reorder: %v", err)
			}
		}},
		{"set cover", func(t *testing.T, _, second recipe.Image) {
			if err := e.images.SetCover(ctx, e.recipe.ID, second.ID, user.User{ID: editor, Role: user.RoleAdmin}); err != nil {
				t.Fatalf("SetCover: %v", err)
			}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e = setup(t)
			editor = createUser(t, e, "mara")
			first, second := upload(t, e, 400, 300), upload(t, e, 400, 300)
			tc.run(t, first, second)

			r, err := e.recipes.ByID(ctx, e.recipe.ID)
			if err != nil {
				t.Fatal(err)
			}
			if r.UpdatedBy.ID != editor {
				t.Fatalf("updatedBy = %q, want the editor %q", r.UpdatedBy.ID, editor)
			}
			if r.CreatedBy.ID != e.owner {
				t.Fatalf("createdBy = %q, want the author %q", r.CreatedBy.ID, e.owner)
			}
		})
	}
}

func lockedForMember(t *testing.T, e env) user.User {
	t.Helper()
	ctx := context.Background()
	m, err := user.NewService(e.conn, "").Create(ctx, user.CreateParams{Username: "ben", Password: "pw", Role: user.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	in := e.recipe.Input
	in.EditPolicy = recipe.PolicyLocked
	if _, err := e.recipes.Update(ctx, e.recipe.ID, user.User{ID: e.owner, Role: user.RoleAdmin}, in); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestImageWritesOnLockedRecipeAreRefused(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	admin := user.User{ID: e.owner, Role: user.RoleAdmin}
	img, err := e.images.Upload(ctx, e.recipe.ID, admin, bytes.NewReader(pngBytes(t, 200, 200)))
	if err != nil {
		t.Fatal(err)
	}
	ben := lockedForMember(t, e)

	if err := e.images.Delete(ctx, e.recipe.ID, img.ID, ben); !errors.Is(err, recipe.ErrEditForbidden) {
		t.Errorf("Delete: err = %v, want ErrEditForbidden", err)
	}
	if _, err := e.images.Reorder(ctx, e.recipe.ID, ben, []string{img.ID}); !errors.Is(err, recipe.ErrEditForbidden) {
		t.Errorf("Reorder: err = %v, want ErrEditForbidden", err)
	}
	if err := e.images.SetCover(ctx, e.recipe.ID, img.ID, ben); !errors.Is(err, recipe.ErrEditForbidden) {
		t.Errorf("SetCover: err = %v, want ErrEditForbidden", err)
	}
}

func TestUploadLockedRefusedBeforeDecode(t *testing.T) {
	e := setup(t)
	ben := lockedForMember(t, e)
	// Not an image: if the guard ran after decoding, this would be ErrUnsupported.
	_, err := e.images.Upload(context.Background(), e.recipe.ID, ben, strings.NewReader("not an image"))
	if !errors.Is(err, recipe.ErrEditForbidden) {
		t.Fatalf("err = %v, want ErrEditForbidden", err)
	}
}

func TestReorderMovesTheCover(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b, c := upload(t, e, 64, 64), upload(t, e, 64, 64), upload(t, e, 64, 64)
	got, err := e.images.Reorder(ctx, e.recipe.ID, adminOf(e), []string{c.ID, a.ID, b.ID})
	if err != nil {
		t.Fatal(err)
	}
	r, err := e.recipes.ByID(ctx, e.recipe.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r.CoverImageID == nil || *r.CoverImageID != c.ID {
		t.Fatalf("cover = %v, want %s", r.CoverImageID, c.ID)
	}
	if got[0].ID != c.ID || got[1].ID != a.ID || got[2].ID != b.ID {
		t.Fatalf("reordered = %+v", got)
	}
}

func TestSetCoverMovesTheImageFirst(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b, c := upload(t, e, 64, 64), upload(t, e, 64, 64), upload(t, e, 64, 64)
	order := func() []string {
		t.Helper()
		r, err := e.recipes.ByID(ctx, e.recipe.ID)
		if err != nil {
			t.Fatal(err)
		}
		ids := make([]string, len(r.Images))
		for i, im := range r.Images {
			ids[i] = im.ID
		}
		return append(ids, *r.CoverImageID)
	}
	for range 2 {
		if err := e.images.SetCover(ctx, e.recipe.ID, c.ID, adminOf(e)); err != nil {
			t.Fatal(err)
		}
		if got := order(); !slices.Equal(got, []string{c.ID, a.ID, b.ID, c.ID}) {
			t.Fatalf("order+cover = %v", got)
		}
	}
}

// photoInput is e's recipe with one step that links phrase to imageID.
func photoInput(e env, imageID string) recipe.Input {
	in := e.recipe.Input
	in.Steps = []recipe.Step{{Text: "Nudeln ins kochende Salzwasser geben.", References: []recipe.IngredientRef{}, Times: []recipe.StepTime{},
		Photos: []recipe.StepPhoto{{Phrase: " ins kochende Salzwasser ", ImageID: imageID}}}}
	return in
}

func TestStepPhotoLinkSurvivesReorderAndDeleteCascades(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b := upload(t, e, 64, 64), upload(t, e, 64, 64)
	r, err := e.recipes.Update(ctx, e.recipe.ID, adminOf(e), photoInput(e, b.ID))
	if err != nil {
		t.Fatal(err)
	}
	if p := r.Steps[0].Photos; len(p) != 1 || p[0].Phrase != "ins kochende Salzwasser" || p[0].ImageID != b.ID {
		t.Fatalf("photos = %+v", p)
	}
	if _, err := e.images.Reorder(ctx, e.recipe.ID, adminOf(e), []string{b.ID, a.ID}); err != nil {
		t.Fatal(err)
	}
	r, _ = e.recipes.ByID(ctx, e.recipe.ID)
	if r.Images[0].ID != b.ID || len(r.Steps[0].Photos) != 1 || r.Steps[0].Photos[0].ImageID != b.ID {
		t.Fatalf("after reorder: images %+v, photos %+v", r.Images, r.Steps[0].Photos)
	}
	if err := e.images.Delete(ctx, e.recipe.ID, b.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	r, _ = e.recipes.ByID(ctx, e.recipe.ID)
	if r.Steps[0].Photos == nil || len(r.Steps[0].Photos) != 0 || r.Steps[0].Text != "Nudeln ins kochende Salzwasser geben." {
		t.Fatalf("after delete: step = %+v", r.Steps[0])
	}
}

func TestStepPhotoOfAnotherRecipeIsRefused(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	other, err := e.recipes.Create(ctx, e.owner, recipe.Input{
		Title: "Anderes", Servings: 2,
		IngredientGroups: []recipe.IngredientGroup{{Ingredients: []recipe.Ingredient{{Name: "Salz"}}}},
		Steps:            []recipe.Step{{Text: "Salzen."}},
	})
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := e.images.Upload(ctx, other.ID, adminOf(e), bytes.NewReader(pngBytes(t, 64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	_, err = e.recipes.Update(ctx, e.recipe.ID, adminOf(e), photoInput(e, foreign.ID))
	var re *recipe.RefError
	if !errors.As(err, &re) || re.Location() != "body.steps[0].photos[0].imageId" {
		t.Fatalf("err = %v, want a RefError at body.steps[0].photos[0].imageId", err)
	}
}

// An editor still holding a link to a photo someone else deleted saves
// without it: the link goes, the phrase stays text, the rest of the save lands.
func TestStepPhotoOfADeletedImageIsDropped(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a := upload(t, e, 64, 64)
	if err := e.images.Delete(ctx, e.recipe.ID, a.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	in := photoInput(e, a.ID)
	in.Title = "Neu"
	r, err := e.recipes.Update(ctx, e.recipe.ID, adminOf(e), in)
	if err != nil {
		t.Fatal(err)
	}
	if r.Title != "Neu" || len(r.Steps[0].Photos) != 0 || r.Steps[0].Text != "Nudeln ins kochende Salzwasser geben." {
		t.Fatalf("recipe = %+v", r)
	}
	if len(in.Steps[0].Photos) != 1 {
		t.Fatal("Update changed the caller's steps")
	}
}

// A client that sends a step without `photos` - the editor leaves the field
// off a step with no links - saves the step without links, not with the old ones.
func TestStepWithoutPhotosDropsItsLinks(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a := upload(t, e, 64, 64)
	if _, err := e.recipes.Update(ctx, e.recipe.ID, adminOf(e), photoInput(e, a.ID)); err != nil {
		t.Fatal(err)
	}
	in := photoInput(e, a.ID)
	in.Steps[0].Photos = nil
	r, err := e.recipes.Update(ctx, e.recipe.ID, adminOf(e), in)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Steps[0].Photos) != 0 {
		t.Fatalf("photos = %+v, want none", r.Steps[0].Photos)
	}
}

func TestSetFocus(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	img := upload(t, e, 300, 400)
	if img.Focus != (recipe.ImageFocus{X: 0.5, Y: 0.5}) {
		t.Fatalf("new photo focus = %+v, want centered", img.Focus)
	}
	editor := user.User{ID: createUser(t, e, "mara"), Role: user.RoleAdmin}
	later := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	e.images.SetClock(func() time.Time { return later })

	want := recipe.ImageFocus{X: 0.5, Y: 0.66}
	got, err := e.images.SetFocus(ctx, e.recipe.ID, img.ID, editor, want)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != img.ID || got.Focus != want || got.Width != img.Width {
		t.Fatalf("SetFocus = %+v, want %s with %+v", got, img.ID, want)
	}
	r, err := e.recipes.ByID(ctx, e.recipe.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r.Images[0].Focus != want {
		t.Fatalf("stored focus = %+v, want %+v", r.Images[0].Focus, want)
	}
	if !r.UpdatedAt.Equal(later) || r.UpdatedBy.ID != editor.ID {
		t.Fatalf("updated %v by %s, want %v by %s", r.UpdatedAt, r.UpdatedBy.ID, later, editor.ID)
	}
}

func TestSetFocusForeignImage(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	f := recipe.ImageFocus{X: 0.2, Y: 0.2}
	if _, err := e.images.SetFocus(ctx, e.recipe.ID, "00000000-0000-7000-8000-000000000000", adminOf(e), f); !errors.Is(err, image.ErrNotFound) {
		t.Errorf("unknown image: err = %v, want ErrNotFound", err)
	}
	if _, err := e.images.SetFocus(ctx, e.recipe.ID, "nope", adminOf(e), f); !errors.Is(err, image.ErrNotFound) {
		t.Errorf("malformed id: err = %v, want ErrNotFound", err)
	}
	foreign := upload(t, e, 64, 64)
	r2, err := e.recipes.Create(ctx, e.owner, e.recipe.Input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.images.SetFocus(ctx, r2.ID, foreign.ID, adminOf(e), f); !errors.Is(err, image.ErrNotFound) {
		t.Errorf("other recipe's photo: err = %v, want ErrNotFound", err)
	}
}

func TestSetFocusLocked(t *testing.T) {
	e := setup(t)
	img := upload(t, e, 64, 64)
	ben := lockedForMember(t, e)
	if _, err := e.images.SetFocus(context.Background(), e.recipe.ID, img.ID, ben, recipe.ImageFocus{X: 0.5, Y: 0.1}); !errors.Is(err, recipe.ErrEditForbidden) {
		t.Fatalf("err = %v, want ErrEditForbidden", err)
	}
}

func TestFocusSurvivesReorderAndDelete(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, b := upload(t, e, 64, 64), upload(t, e, 64, 64)
	want := recipe.ImageFocus{X: 0.5, Y: 0.66}
	if _, err := e.images.SetFocus(ctx, e.recipe.ID, b.ID, adminOf(e), want); err != nil {
		t.Fatal(err)
	}
	order, err := e.images.Reorder(ctx, e.recipe.ID, adminOf(e), []string{b.ID, a.ID})
	if err != nil {
		t.Fatal(err)
	}
	if order[0].Focus != want {
		t.Fatalf("reorder answer focus = %+v, want %+v", order[0].Focus, want)
	}
	if err := e.images.Delete(ctx, e.recipe.ID, a.ID, adminOf(e)); err != nil {
		t.Fatal(err)
	}
	r, _ := e.recipes.ByID(ctx, e.recipe.ID)
	if len(r.Images) != 1 || r.Images[0].ID != b.ID || r.Images[0].Focus != want {
		t.Fatalf("images = %+v, want only %s with %+v", r.Images, b.ID, want)
	}
}
