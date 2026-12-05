package user_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/s-frei/rezepte/service/internal/user"
)

const issuer = "https://id.example"

func TestLinkIdentity(t *testing.T) {
	ctx := context.Background()
	_, svc, sam, kim := seedTwo(t)

	if _, err := svc.LinkIdentity(ctx, sam.ID, issuer, "sub-sam"); err != nil {
		t.Fatalf("link: %v", err)
	}
	if got, err := svc.ByIdentity(ctx, issuer, "sub-sam"); err != nil || got.ID != sam.ID {
		t.Fatalf("ByIdentity = %+v, %v; want sam", got, err)
	}
	if _, err := svc.LinkIdentity(ctx, sam.ID, issuer, "sub-sam"); err != nil {
		t.Fatalf("relinking the same identity: %v, want nil", err)
	}
	if _, err := svc.LinkIdentity(ctx, kim.ID, issuer, "sub-sam"); !errors.Is(err, user.ErrIdentityTaken) {
		t.Fatalf("same identity to kim: %v, want ErrIdentityTaken", err)
	}
	if _, err := svc.LinkIdentity(ctx, sam.ID, issuer, "sub-other"); !errors.Is(err, user.ErrIdentityTaken) {
		t.Fatalf("second identity at one issuer: %v, want ErrIdentityTaken", err)
	}
	if _, err := svc.ByIdentity(ctx, "https://other.example", "sub-sam"); !errors.Is(err, user.ErrNotFound) {
		t.Fatalf("other issuer: %v, want ErrNotFound", err)
	}
	if _, err := svc.IdentityLinkedAt(ctx, sam.ID, issuer); err != nil {
		t.Fatalf("IdentityLinkedAt: %v", err)
	}
	if _, err := svc.IdentityLinkedAt(ctx, kim.ID, issuer); !errors.Is(err, user.ErrNotFound) {
		t.Fatalf("IdentityLinkedAt of kim: %v, want ErrNotFound", err)
	}
	if _, err := svc.LinkIdentity(ctx, kim.ID, "https://other.example", "sub-kim"); err != nil {
		t.Fatal(err)
	}
	linked, err := svc.LinkedUserIDs(ctx, issuer)
	if err != nil || !linked[sam.ID] || linked[kim.ID] {
		t.Fatalf("LinkedUserIDs = %v, %v; want only sam", linked, err)
	}
}

func TestUnlinkIdentity(t *testing.T) {
	ctx := context.Background()
	_, svc, sam, _ := seedTwo(t)
	anna, err := svc.Create(ctx, user.CreateParams{Username: "anna", Role: user.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range []user.User{sam, anna} {
		if _, err := svc.LinkIdentity(ctx, u.ID, issuer, "sub-"+u.Username); err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.UnlinkIdentity(ctx, anna.ID, issuer); !errors.Is(err, user.ErrLastCredential) {
		t.Fatalf("unlink without password: %v, want ErrLastCredential", err)
	}
	if err := svc.UnlinkIdentity(ctx, sam.ID, issuer); err != nil {
		t.Fatalf("unlink: %v", err)
	}
	if err := svc.UnlinkIdentity(ctx, sam.ID, issuer); !errors.Is(err, user.ErrNotFound) {
		t.Fatalf("unlink twice: %v, want ErrNotFound", err)
	}
	if _, err := svc.ByIdentity(ctx, issuer, "sub-sam"); !errors.Is(err, user.ErrNotFound) {
		t.Fatalf("after unlink: %v, want ErrNotFound", err)
	}
}

func TestDeletedUserTakesTheIdentity(t *testing.T) {
	ctx := context.Background()
	_, svc, sam, kim := seedTwo(t)
	if _, err := svc.LinkIdentity(ctx, kim.ID, issuer, "sub-kim"); err != nil {
		t.Fatal(err)
	}
	if err := svc.Delete(ctx, sam, kim.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ByIdentity(ctx, issuer, "sub-kim"); !errors.Is(err, user.ErrNotFound) {
		t.Fatalf("after delete: %v, want ErrNotFound", err)
	}
}

func TestCreateFromIdentityCreatesMember(t *testing.T) {
	ctx := context.Background()
	_, svc, _, _ := seedTwo(t)
	u, created, err := svc.CreateFromIdentity(ctx, user.IdentityAccount{Issuer: issuer, Subject: "s1", Username: "lena", DisplayName: "Lena K."})
	if err != nil || !created {
		t.Fatalf("created = %v, err = %v", created, err)
	}
	if u.Role != user.RoleUser || u.HasPassword || u.DisplayName != "Lena K." || u.Locale != user.BaseLocale || u.Color == "" {
		t.Fatalf("user = %+v", u)
	}
	if got, err := svc.ByIdentity(ctx, issuer, "s1"); err != nil || got.ID != u.ID {
		t.Fatalf("ByIdentity = %+v, %v", got, err)
	}
}

func TestCreateFromIdentityCollision(t *testing.T) {
	ctx := context.Background()
	_, svc, _, _ := seedTwo(t)
	for _, name := range []string{"lena", "Lena-2"} {
		if _, err := svc.Create(ctx, user.CreateParams{Username: name, Role: user.RoleUser}); err != nil {
			t.Fatal(err)
		}
	}
	u, _, err := svc.CreateFromIdentity(ctx, user.IdentityAccount{Issuer: issuer, Subject: "s1", Username: "lena"})
	if err != nil || u.Username != "lena-3" {
		t.Fatalf("username = %q, %v; want lena-3", u.Username, err)
	}
	for i := 4; i <= 9; i++ {
		if _, err := svc.Create(ctx, user.CreateParams{Username: fmt.Sprintf("lena-%d", i), Role: user.RoleUser}); err != nil {
			t.Fatal(err)
		}
	}
	u, _, err = svc.CreateFromIdentity(ctx, user.IdentityAccount{Issuer: issuer, Subject: "s2", Username: "lena"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(u.Username, "lena-") || len(u.Username) != len("lena-")+6 || u.Username != strings.ToLower(u.Username) {
		t.Fatalf("username = %q", u.Username)
	}
}

func TestCreateFromIdentityExisting(t *testing.T) {
	ctx := context.Background()
	_, svc, _, _ := seedTwo(t)
	a := user.IdentityAccount{Issuer: issuer, Subject: "s1", Username: "lena"}
	first, _, err := svc.CreateFromIdentity(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	before, err := svc.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	again, created, err := svc.CreateFromIdentity(ctx, a)
	if err != nil || created || again.ID != first.ID {
		t.Fatalf("again = %+v, created = %v, err = %v", again, created, err)
	}
	after, err := svc.List(ctx)
	if err != nil || len(after) != len(before) {
		t.Fatalf("users %d -> %d (%v), want unchanged", len(before), len(after), err)
	}
}

func TestCreateFromIdentityConcurrent(t *testing.T) {
	ctx := context.Background()
	_, svc, _, _ := seedTwo(t)
	const n = 8
	var wg sync.WaitGroup
	ids, made, errs := make([]string, n), make([]bool, n), make([]error, n)
	for i := range n {
		wg.Go(func() {
			u, c, err := svc.CreateFromIdentity(ctx, user.IdentityAccount{Issuer: issuer, Subject: "s1", Username: "lena"})
			ids[i], made[i], errs[i] = u.ID, c, err
		})
	}
	wg.Wait()
	createdCount := 0
	for i := range n {
		if errs[i] != nil || ids[i] != ids[0] {
			t.Fatalf("call %d: id %q (want %q), err %v", i, ids[i], ids[0], errs[i])
		}
		if made[i] {
			createdCount++
		}
	}
	if createdCount != 1 {
		t.Fatalf("created %d times, want 1", createdCount)
	}
}

func TestCreateFromIdentityBadDisplayName(t *testing.T) {
	_, svc, _, _ := seedTwo(t)
	u, created, err := svc.CreateFromIdentity(context.Background(), user.IdentityAccount{
		Issuer: issuer, Subject: "s1", Username: "lena", DisplayName: strings.Repeat("x", 65),
	})
	if err != nil || !created || u.DisplayName != "lena" {
		t.Fatalf("user = %+v, created = %v, err = %v", u, created, err)
	}
}
