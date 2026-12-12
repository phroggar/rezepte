package settings_test

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/settings"
	"github.com/s-frei/rezepte/service/internal/user"
)

func TestDefaultsToOpen(t *testing.T) {
	svc := settings.NewService(dbtest.Open(t))
	got, err := svc.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.RecipesLockedByDefault {
		t.Error("RecipesLockedByDefault = true on a fresh instance, want false")
	}
	if got.LinkPreviews {
		t.Error("LinkPreviews = true on a fresh instance, want false")
	}
	if got.LinkPreviewMinutes != 15 {
		t.Errorf("LinkPreviewMinutes = %d on a fresh instance, want 15", got.LinkPreviewMinutes)
	}
	if got.PublicShares {
		t.Error("PublicShares = true on a fresh instance, want false")
	}
	if got.PublicShareDefaultDays != nil {
		t.Errorf("PublicShareDefaultDays = %v on a fresh instance, want nil", got.PublicShareDefaultDays)
	}
	if got.PublicShareMaxDays != nil {
		t.Errorf("PublicShareMaxDays = %v on a fresh instance, want nil", got.PublicShareMaxDays)
	}
	if !got.PublicShareAttribution {
		t.Error("PublicShareAttribution = false on a fresh instance, want true")
	}
	if got.PublicShareSharer {
		t.Error("PublicShareSharer = true on a fresh instance, want false: a stranger learns a name only once the owner chose so")
	}
}

func TestOnlyTheOwnerSetsShareAttribution(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	admin := user.User{ID: "a", Role: user.RoleAdmin}
	if _, err := svc.Update(ctx, admin, settings.Patch{PublicShareAttribution: new(false)}); !errors.Is(err, settings.ErrOwnerRequired) {
		t.Errorf("admin switch: err = %v, want ErrOwnerRequired", err)
	}
	owner := user.User{ID: "o", Role: user.RoleSuperadmin}
	if _, err := svc.Update(ctx, owner, settings.Patch{PublicShareAttribution: new(false)}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.PublicShareAttribution {
		t.Error("PublicShareAttribution = true after switching it off")
	}
}

func TestOnlyTheOwnerNamesTheSharer(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	if _, err := svc.Update(ctx, user.User{ID: "a", Role: user.RoleAdmin}, settings.Patch{PublicShareSharer: new(true)}); !errors.Is(err, settings.ErrOwnerRequired) {
		t.Errorf("admin switch: err = %v, want ErrOwnerRequired", err)
	}
	if _, err := svc.Update(ctx, user.User{ID: "o", Role: user.RoleSuperadmin}, settings.Patch{PublicShareSharer: new(true)}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !got.PublicShareSharer {
		t.Error("PublicShareSharer = false after switching it on")
	}
}

func TestOnlyTheOwnerSetsLinkPreviews(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	admin := user.User{ID: "a", Role: user.RoleAdmin}
	if _, err := svc.Update(ctx, admin, settings.Patch{LinkPreviews: new(true)}); !errors.Is(err, settings.ErrOwnerRequired) {
		t.Errorf("admin switch: err = %v, want ErrOwnerRequired", err)
	}
	if _, err := svc.Update(ctx, admin, settings.Patch{LinkPreviewMinutes: new(60)}); !errors.Is(err, settings.ErrOwnerRequired) {
		t.Errorf("admin lifetime: err = %v, want ErrOwnerRequired", err)
	}
	owner := user.User{ID: "o", Role: user.RoleSuperadmin}
	if _, err := svc.Update(ctx, owner, settings.Patch{LinkPreviewMinutes: new(30)}); !errors.Is(err, settings.ErrUnknownLifetime) {
		t.Errorf("30 minutes: err = %v, want ErrUnknownLifetime", err)
	}
	if _, err := svc.Update(ctx, owner, settings.Patch{LinkPreviews: new(true)}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Update(ctx, owner, settings.Patch{LinkPreviewMinutes: new(1440)}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !got.LinkPreviews || got.LinkPreviewMinutes != 1440 {
		t.Errorf("got %+v, want previews on for 1440 minutes", got)
	}
}

func TestLinkPreviewKeyIsStable(t *testing.T) {
	ctx := context.Background()
	conn := dbtest.Open(t)
	first, err := settings.NewService(conn).LinkPreviewKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 32 {
		t.Fatalf("key has %d bytes, want 32", len(first))
	}
	second, err := settings.NewService(conn).LinkPreviewKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first, second) {
		t.Error("a second service read a different key")
	}
}

func TestShareLifetimes(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	admin := user.User{ID: "a", Role: user.RoleAdmin}
	owner := user.User{ID: "o", Role: user.RoleSuperadmin}

	if err := svc.SetShareLifetimes(ctx, admin, new(30), new(7)); !errors.Is(err, settings.ErrOwnerRequired) {
		t.Errorf("admin: err = %v, want ErrOwnerRequired", err)
	}

	// A default above the new maximum is lowered to the maximum.
	if err := svc.SetShareLifetimes(ctx, owner, new(30), new(7)); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.PublicShareDefaultDays == nil || *got.PublicShareDefaultDays != 7 {
		t.Errorf("PublicShareDefaultDays = %v, want 7 (lowered to the maximum)", got.PublicShareDefaultDays)
	}
	if got.PublicShareMaxDays == nil || *got.PublicShareMaxDays != 7 {
		t.Errorf("PublicShareMaxDays = %v, want 7", got.PublicShareMaxDays)
	}

	// Both nil is permanent for both.
	if err := svc.SetShareLifetimes(ctx, owner, nil, nil); err != nil {
		t.Fatal(err)
	}
	got, err = svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.PublicShareDefaultDays != nil || got.PublicShareMaxDays != nil {
		t.Errorf("got %+v, want both nil (permanent)", got)
	}

	if err := svc.SetShareLifetimes(ctx, owner, new(2), nil); !errors.Is(err, settings.ErrUnknownShareLifetime) {
		t.Errorf("2 days: err = %v, want ErrUnknownShareLifetime", err)
	}
}

func TestMigrationRefusesDefaultAboveMaximum(t *testing.T) {
	conn := dbtest.Open(t)
	_, err := conn.ExecContext(context.Background(),
		`UPDATE instance_settings SET public_share_default_days = 30, public_share_max_days = 7`)
	if err == nil {
		t.Error("UPDATE with default above maximum succeeded, want a CHECK failure")
	}
}

func TestOnlyTheOwnerSetsTheLock(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	for _, role := range []user.Role{user.RoleUser, user.RoleAdmin} {
		_, err := svc.Update(ctx, user.User{ID: "x", Role: role}, settings.Patch{RecipesLockedByDefault: new(true)})
		if !errors.Is(err, settings.ErrOwnerRequired) {
			t.Errorf("%s: err = %v, want ErrOwnerRequired", role, err)
		}
	}
	if _, err := svc.Update(ctx, user.User{ID: "o", Role: user.RoleSuperadmin}, settings.Patch{RecipesLockedByDefault: new(true)}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !got.RecipesLockedByDefault {
		t.Error("owner write did not land")
	}
	again, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !again.RecipesLockedByDefault {
		t.Error("Get after the owner's write = false, want true")
	}
}

func TestSetRecipeDigestHour(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.RecipeDigestHour != 17 {
		t.Errorf("RecipeDigestHour = %d on a fresh instance, want 17", got.RecipeDigestHour)
	}
	admin := user.User{ID: "a", Role: user.RoleAdmin}
	if _, err := svc.Update(ctx, admin, settings.Patch{RecipeDigestHour: new(6)}); !errors.Is(err, settings.ErrOwnerRequired) {
		t.Errorf("admin: err = %v, want ErrOwnerRequired", err)
	}
	owner := user.User{ID: "o", Role: user.RoleSuperadmin}
	for _, hour := range []int{24, -1} {
		if _, err := svc.Update(ctx, owner, settings.Patch{RecipeDigestHour: new(hour)}); !errors.Is(err, settings.ErrUnknownHour) {
			t.Errorf("hour %d: err = %v, want ErrUnknownHour", hour, err)
		}
	}
	if _, err := svc.Update(ctx, owner, settings.Patch{RecipeDigestHour: new(6)}); err != nil {
		t.Fatal(err)
	}
	if got, err = svc.Get(ctx); err != nil {
		t.Fatal(err)
	}
	if got.RecipeDigestHour != 6 {
		t.Errorf("RecipeDigestHour = %d after setting 6", got.RecipeDigestHour)
	}
}

// A patch with one refused value writes nothing, not the fields before it.
func TestUpdateRefusedWritesNothing(t *testing.T) {
	ctx := context.Background()
	svc := settings.NewService(dbtest.Open(t))
	owner := user.User{ID: "o", Role: user.RoleSuperadmin}
	on, hour := true, 25
	if _, err := svc.Update(ctx, owner, settings.Patch{LinkPreviews: &on, RecipeDigestHour: &hour}); !errors.Is(err, settings.ErrUnknownHour) {
		t.Fatalf("err = %v, want ErrUnknownHour", err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.LinkPreviews {
		t.Error("LinkPreviews switched on by a refused patch")
	}
	hour = 6
	got, err = svc.Update(ctx, owner, settings.Patch{LinkPreviews: &on, RecipeDigestHour: &hour})
	if err != nil || !got.LinkPreviews || got.RecipeDigestHour != 6 {
		t.Fatalf("Update = %+v, %v", got, err)
	}
}
