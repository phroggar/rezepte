package db_test

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/demo"
	"github.com/s-frei/rezepte/service/internal/user"
)

// objects counts what the schema holds, so a refused database can be shown
// untouched.
func objects(t *testing.T, conn *sql.DB) int {
	t.Helper()
	var n int
	if err := conn.QueryRowContext(t.Context(), `SELECT count(*) FROM sqlite_master`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func dbVersion(t *testing.T, conn *sql.DB) int64 {
	t.Helper()
	var v int64
	if err := conn.QueryRowContext(t.Context(),
		`SELECT coalesce(max(version_id), 0) FROM goose_db_version WHERE is_applied`).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

// TestEveryMigrationDownWithData steps a demo instance, with members, photos,
// comments, lists and plans, plus a row in every table the demo leaves empty,
// down one migration at a time: a Down section that loses rows of a table it
// keeps fails here. It counts rows only; a Down that blanks a column it keeps
// passes.
func TestEveryMigrationDownWithData(t *testing.T) {
	ctx := context.Background()
	conn := dbtest.Open(t)
	if _, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "demo", Password: "demo1234", Role: user.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	quiet := slog.New(slog.DiscardHandler)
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
	fillWhatTheDemoLeavesEmpty(t, conn)
	before := rowCounts(t, conn)
	for table, n := range before {
		if n == 0 {
			t.Errorf("%s is empty, so a Down that loses its rows passes here: give it a row in fillWhatTheDemoLeavesEmpty", table)
		}
	}
	for v := dbVersion(t, conn) - 1; v >= 0; v-- {
		if _, err := db.MigrateDownTo(ctx, conn, v); err != nil {
			t.Fatalf("down to %d: %v", v, err)
		}
		if got := dbVersion(t, conn); got != v {
			t.Fatalf("at %d after going down to %d", got, v)
		}
		after := rowCounts(t, conn)
		for table, n := range after {
			if n < before[table] {
				t.Errorf("down to %d: %s lost rows, %d -> %d", v, table, before[table], n)
			}
		}
		before = after
	}
}

// fillWhatTheDemoLeavesEmpty gives a row to each table the demo seed does not
// write, such as sessions, push subscriptions and their alarms.
func fillWhatTheDemoLeavesEmpty(t *testing.T, conn *sql.DB) {
	t.Helper()
	const now = "2026-01-01T00:00:00Z"
	var userID, recipeID string
	if err := conn.QueryRowContext(t.Context(), `SELECT id FROM users LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRowContext(t.Context(), `SELECT id FROM recipes LIMIT 1`).Scan(&recipeID); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('s1', $1, $3, $3)`,
		`INSERT INTO shares (id, token, recipe_id, created_by, created_at) VALUES ('sh1', 'tok', $2, $1, $3)`,
		`INSERT INTO email_confirmations (id, user_id, address, expires_at, created_at) VALUES ('e1', $1, 'a@example.org', $3, $3)`,
		`INSERT INTO notification_group_optouts (user_id, grp, channel) VALUES ($1, 'household', 'mail')`,
		`INSERT INTO notification_optouts (user_id, kind, channel) VALUES ($1, 'comment', 'mail')`,
		`INSERT INTO user_identities (user_id, issuer, subject, created_at) VALUES ($1, 'https://idp.example.org', 'sub', $3)`,
		`INSERT INTO mail_log (kind, recipient, subject, status, created_at) VALUES ('k', 'a@example.org', 's', 'sent', $3)`,
		`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES ('p1', $1, 's1', 'https://push.example.org/1', x'00', x'00', $3)`,
		`INSERT INTO timer_alarms (id, subscription_id, fire_at, title, body, url, created_at) VALUES ('a1', 'p1', $3, 't', 'b', '/', $3)`,
		`INSERT INTO favorites (user_id, recipe_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
		`INSERT INTO shopping_department_overrides (name_key, department, updated_by, updated_at) VALUES ('salt', 'spices', $1, $3)`,
		`INSERT INTO calendar_feeds (user_id, token_hash, created_at) VALUES ($1, 'hash', $3)`,
		`INSERT INTO ai_scans (id, user_id, job, finished_at) VALUES ('sc1', $1, '{}', $3)`,
		`INSERT INTO ai_scan_photos (scan_id, n, mime, data) VALUES ('sc1', 0, 'image/png', x'00')`,
	} {
		if _, err := conn.ExecContext(t.Context(), q, userID, recipeID, now); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
}

// rowCounts counts the rows of every table, goose's and SQLite's own aside,
// and the shadow tables of the search index, whose segments change shape
// whenever it is rebuilt; recipes_fts itself counts its documents.
func rowCounts(t *testing.T, conn *sql.DB) map[string]int {
	t.Helper()
	rows, err := conn.QueryContext(t.Context(),
		`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'goose_%' AND name NOT LIKE 'sqlite_%'
		 AND name NOT LIKE '%\_fts\_%' ESCAPE '\'`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, name)
	}
	_ = rows.Close()
	counts := make(map[string]int, len(tables))
	for _, table := range tables {
		var n int
		if err := conn.QueryRowContext(t.Context(), `SELECT count(*) FROM "`+table+`"`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		counts[table] = n
	}
	return counts
}

// TestNewerDatabaseIsRefused stands in for a newer Rezepte having run: the
// database carries a migration this binary lacks, and neither Migrate nor
// MigrateDownTo touches it.
func TestNewerDatabaseIsRefused(t *testing.T) {
	ctx := context.Background()
	conn := dbtest.Open(t)
	known := dbVersion(t, conn)
	if _, err := conn.ExecContext(ctx,
		`INSERT INTO goose_db_version (version_id, is_applied) VALUES (?, 1)`, known+1); err != nil {
		t.Fatal(err)
	}
	want := objects(t, conn)

	var newer *db.NewerError
	if err := db.Migrate(ctx, conn); !errors.As(err, &newer) || newer.Database != known+1 || newer.Known != known {
		t.Fatalf("Migrate = %v, want NewerError{%d, %d}", err, known+1, known)
	}
	if _, err := db.MigrateDownTo(ctx, conn, known-1); !errors.As(err, &newer) {
		t.Fatalf("MigrateDownTo = %v, want NewerError", err)
	}
	if objects(t, conn) != want || dbVersion(t, conn) != known+1 {
		t.Fatal("a refused database was changed")
	}
}

func TestMigrateDownToOutOfRange(t *testing.T) {
	conn := dbtest.Open(t)
	known := dbVersion(t, conn)
	for _, v := range []int64{-1, known + 1} {
		if _, err := db.MigrateDownTo(t.Context(), conn, v); err == nil {
			t.Errorf("MigrateDownTo(%d) = nil, want an error", v)
		}
	}
	if undone, err := db.MigrateDownTo(t.Context(), conn, known); err != nil || len(undone) != 0 {
		t.Errorf("MigrateDownTo(current) = %v, %v; want nothing undone", undone, err)
	}
}
