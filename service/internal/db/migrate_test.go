package db

import (
	"database/sql"
	"path/filepath"
	"slices"
	"testing"

	"github.com/pressly/goose/v3"
)

// openAt opens a fresh database migrated up to version, and the provider
// that moves it further.
func openAt(t *testing.T, version int64) (*sql.DB, *goose.Provider) {
	t.Helper()
	conn, err := Open(t.Context(), filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	provider, err := newProvider(conn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(t.Context(), version); err != nil {
		t.Fatalf("up to %d: %v", version, err)
	}
	return conn, provider
}

// TestRecipeCommentsMigrationDownAndUp rolls 0014 back and applies it again,
// so its Down section is known to undo exactly what its Up section creates.
func TestRecipeCommentsMigrationDownAndUp(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, goose.MaxVersion)
	tables := func() int {
		t.Helper()
		var n int
		if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master
			WHERE type = 'table' AND name IN ('recipe_comments', 'recipe_comment_reads')`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	if _, err := provider.DownTo(ctx, 13); err != nil {
		t.Fatalf("down to 13: %v", err)
	}
	if n := tables(); n != 0 {
		t.Fatalf("%d comment tables left after down", n)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	if n := tables(); n != 2 {
		t.Fatalf("%d comment tables after up, want 2", n)
	}
}

// TestPushMigrationDownAndUp rolls 0019 back and applies it again, so its
// Down section undoes the push tables and the VAPID key column.
func TestPushMigrationDownAndUp(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, goose.MaxVersion)
	objects := func() int {
		t.Helper()
		var n int
		if err := conn.QueryRowContext(ctx, `SELECT
			(SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('push_subscriptions', 'timer_alarms'))
			+ (SELECT COUNT(*) FROM pragma_table_info('instance_settings') WHERE name = 'vapid_key')`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	if n := objects(); n != 3 {
		t.Fatalf("%d push objects after up, want 3", n)
	}
	if _, err := provider.DownTo(ctx, 18); err != nil {
		t.Fatalf("down to 18: %v", err)
	}
	if n := objects(); n != 0 {
		t.Fatalf("%d push objects left after down", n)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

// TestCommentImagesMigrationDownAndUp rolls 0020 back and applies it again,
// with a row in the table, so its Down section is known to undo exactly what
// its Up section creates.
func TestCommentImagesMigrationDownAndUp(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, goose.MaxVersion)
	objects := func() int {
		t.Helper()
		var n int
		if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master
			WHERE name IN ('comment_images', 'comment_images_comment_idx', 'comment_images_staged_idx',
				'comment_images_recipe_idx', 'comment_images_recipe_image_idx')`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at)
			VALUES ('u1', 'u', 'U', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO recipes (id, slug, title, created_by, created_at, updated_by, updated_at)
			VALUES ('r1', 'r', 'R', 'u1', 't', 'u1', 't')`,
		`INSERT INTO recipe_comments (recipe_id, author_id, body, created_at) VALUES ('r1', 'u1', 'hi', 't')`,
		`INSERT INTO comment_images (id, recipe_id, comment_id, uploader_id, width, height, size_bytes, created_at)
			VALUES ('c1', 'r1', 1, 'u1', 10, 10, 100, 't')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if n := objects(); n != 5 {
		t.Fatalf("%d comment image objects after up, want 5", n)
	}
	if _, err := provider.DownTo(ctx, 19); err != nil {
		t.Fatalf("down to 19: %v", err)
	}
	if n := objects(); n != 0 {
		t.Fatalf("%d comment image objects left after down", n)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	if n := objects(); n != 5 {
		t.Fatalf("%d comment image objects after up again, want 5", n)
	}
}

// TestNotificationChannelsMigration moves 0020's mail opt-outs into 0021's
// channels: a group with every kind off becomes one group row, the rest stay
// kind rows, push starts empty; Down expands the group rows back.
func TestNotificationChannelsMigration(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 20)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at) VALUES
			('a', 'a', 'A', 'x', 'user', '#000', 'en', 't', 't'),
			('b', 'b', 'B', 'x', 'user', '#000', 'en', 't', 't'),
			('c', 'c', 'C', 'x', 'admin', '#000', 'en', 't', 't')`,
		`INSERT INTO notification_optouts (user_id, kind) VALUES
			('a', 'comment'), ('a', 'recipe'), ('b', 'comment'), ('c', 'invite_accepted')`,
		`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('sa', 'a', 't', 't')`,
		`INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('old', 'a', 'https://x/old', x'00', x'00', 't')`,
		`INSERT INTO timer_alarms (id, subscription_id, fire_at, title, body, url, created_at) VALUES ('al', 'old', 't', 'T', '', '/recipes/x', 't')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	rows := func(query string) []string {
		t.Helper()
		r, err := conn.QueryContext(ctx, query)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = r.Close() }()
		var got []string
		for r.Next() {
			var a, b, c string
			if err := r.Scan(&a, &b, &c); err != nil {
				t.Fatal(err)
			}
			got = append(got, a+":"+b+":"+c)
		}
		if err := r.Err(); err != nil {
			t.Fatal(err)
		}
		return got
	}

	if _, err := provider.UpTo(ctx, 21); err != nil {
		t.Fatalf("up to 21: %v", err)
	}
	if got := rows(`SELECT user_id, kind, channel FROM notification_optouts ORDER BY 1, 2`); !slices.Equal(got, []string{"b:comment:mail"}) {
		t.Errorf("kind rows %v", got)
	}
	if got := rows(`SELECT user_id, grp, channel FROM notification_group_optouts ORDER BY 1, 2`); !slices.Equal(got, []string{"a:household:mail", "c:admin:mail"}) {
		t.Errorf("group rows %v", got)
	}
	if _, err := conn.ExecContext(ctx, `INSERT INTO notification_optouts (user_id, kind, channel) VALUES ('a', 'comment', 'sms')`); err == nil {
		t.Error("channel sms accepted")
	}
	var alerts string
	if err := conn.QueryRowContext(ctx, `SELECT mail_alert_last_at FROM instance_settings WHERE id = 1`).Scan(&alerts); err != nil || alerts != "" {
		t.Errorf("mail alert state %q, %v", alerts, err)
	}

	count := func(query string) int {
		t.Helper()
		var n int
		if err := conn.QueryRowContext(ctx, query).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := count(`SELECT (SELECT COUNT(*) FROM push_subscriptions) + (SELECT COUNT(*) FROM timer_alarms)`); n != 0 {
		t.Errorf("%d subscriptions and alarms without a session kept", n)
	}
	for _, q := range []string{
		`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES
			('p1', 'a', 'sa', 'https://x/1', x'00', x'00', 't')`,
		`INSERT INTO timer_alarms (id, subscription_id, fire_at, title, body, url, created_at) VALUES ('a1', 'p1', 't', 'T', '', '/recipes/x', 't')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err := conn.ExecContext(ctx, `INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES
		('p2', 'a', 'gone', 'https://x/2', x'00', x'00', 't')`); err == nil {
		t.Error("subscription of an unknown session accepted")
	}

	if _, err := provider.DownTo(ctx, 20); err != nil {
		t.Fatalf("down to 20: %v", err)
	}
	if n := count(`SELECT (SELECT COUNT(*) FROM push_subscriptions WHERE id = 'p1') + (SELECT COUNT(*) FROM timer_alarms WHERE subscription_id = 'p1')
		+ (SELECT COUNT(*) FROM pragma_table_info('push_subscriptions') WHERE name = 'session_id')`); n != 2 {
		t.Errorf("after down: %d of subscription, alarm and no session column", n)
	}
	if got := rows(`SELECT user_id, kind, '' FROM notification_optouts ORDER BY 1, 2`); !slices.Equal(got, []string{"a:comment:", "a:recipe:", "b:comment:", "c:invite_accepted:"}) {
		t.Errorf("rows after down %v", got)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	if _, err := conn.ExecContext(ctx, `INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES
		('p3', 'a', 'sa', 'https://x/3', x'00', x'00', 't')`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `DELETE FROM sessions WHERE id = 'sa'`); err != nil {
		t.Fatal(err)
	}
	if n := count(`SELECT COUNT(*) FROM push_subscriptions`); n != 0 {
		t.Errorf("%d subscriptions outlive their session", n)
	}
}

// TestCoverFirstMigration moves a recipe's cover to position 0, leaves a
// recipe whose cover is already first alone and gives a recipe without one
// its first photo; Down is a no-op.
func TestCoverFirstMigration(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 21)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at)
			VALUES ('u1', 'u', 'U', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO recipes (id, slug, title, created_by, created_at, updated_by, updated_at, cover_image_id) VALUES
			('r1', 'r1', 'R1', 'u1', 't', 'u1', 't', 'b'),
			('r2', 'r2', 'R2', 'u1', 't', 'u1', 't', 'x')`,
		`INSERT INTO recipes (id, slug, title, created_by, created_at, updated_by, updated_at) VALUES
			('r3', 'r3', 'R3', 'u1', 't', 'u1', 't'), ('r4', 'r4', 'R4', 'u1', 't', 'u1', 't')`,
		`INSERT INTO images (id, recipe_id, filename, width, height, size_bytes, position, created_at) VALUES
			('a', 'r1', 'a', 1, 1, 1, 0, 't'), ('b', 'r1', 'b', 1, 1, 1, 1, 't'), ('c', 'r1', 'c', 1, 1, 1, 2, 't'),
			('x', 'r2', 'x', 1, 1, 1, 0, 't'), ('y', 'r2', 'y', 1, 1, 1, 1, 't'),
			('p', 'r3', 'p', 1, 1, 1, 0, 't'), ('q', 'r3', 'q', 1, 1, 1, 1, 't'),
			('m', 'r4', 'm', 1, 1, 1, 2, 't'), ('n', 'r4', 'n', 1, 1, 1, 1, 't')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	order := func() string {
		t.Helper()
		var s string
		if err := conn.QueryRowContext(ctx, `SELECT group_concat(id || position, ' ') FROM (SELECT * FROM images ORDER BY recipe_id, position)`).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	if _, err := provider.UpTo(ctx, 22); err != nil {
		t.Fatalf("up to 22: %v", err)
	}
	if got, want := order(), "b0 a1 c2 x0 y1 p0 q1 n1 m2"; got != want {
		t.Fatalf("after up = %q, want %q", got, want)
	}
	// A recipe without a cover gets its first photo, wherever its positions start.
	var covers string
	if err := conn.QueryRowContext(ctx, `SELECT group_concat(cover_image_id, ' ') FROM (SELECT * FROM recipes WHERE id IN ('r3', 'r4') ORDER BY id)`).Scan(&covers); err != nil || covers != "p n" {
		t.Fatalf("covers of recipes without one = %q, %v; want p n", covers, err)
	}
	if _, err := provider.DownTo(ctx, 21); err != nil {
		t.Fatalf("down to 21: %v", err)
	}
	if got, want := order(), "b0 a1 c2 x0 y1 p0 q1 n1 m2"; got != want {
		t.Fatalf("after down = %q, want %q", got, want)
	}
}

// TestCommentImagePositionMigration numbers existing attached photos by
// insertion order; Down drops the column.
func TestCommentImagePositionMigration(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 22)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at)
			VALUES ('u1', 'u', 'U', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO recipes (id, slug, title, created_by, created_at, updated_by, updated_at)
			VALUES ('r1', 'r', 'R', 'u1', 't', 'u1', 't')`,
		`INSERT INTO recipe_comments (recipe_id, author_id, body, created_at) VALUES ('r1', 'u1', 'hi', 't')`,
		`INSERT INTO comment_images (id, recipe_id, comment_id, uploader_id, width, height, size_bytes, created_at) VALUES
			('x', 'r1', 1, 'u1', 10, 10, 100, 't'), ('y', 'r1', 1, 'u1', 10, 10, 100, 't')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err := provider.UpTo(ctx, 23); err != nil {
		t.Fatalf("up to 23: %v", err)
	}
	var got string
	if err := conn.QueryRowContext(ctx, `SELECT group_concat(id || position, ' ') FROM (SELECT * FROM comment_images ORDER BY position)`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != "x0 y1" {
		t.Fatalf("positions = %q, want %q", got, "x0 y1")
	}
	if _, err := provider.DownTo(ctx, 22); err != nil {
		t.Fatalf("down to 22: %v", err)
	}
}

// TestUserLastActiveMigration backfills 0025's last_active_at from the later
// of a session's last renewal (expiry minus 30 days) and a token's last use;
// an account with neither stays NULL. Down drops the column.
func TestUserLastActiveMigration(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 24)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at) VALUES
			('s', 's', 'S', 'x', 'user', '#000', 'en', 't', 't'),
			('a', 'a', 'A', 'x', 'admin', '#000', 'en', 't', 't'),
			('n', 'n', 'N', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES
			('s1', 's', '2026-03-01T10:00:00Z', 't'), ('s2', 's', '2026-03-05T10:00:00Z', 't'),
			('a1', 'a', '2026-03-31T08:00:00Z', 't')`,
		`INSERT INTO api_tokens (id, user_id, name, token_hash, token_prefix, scopes, created_at, last_used_at) VALUES
			('t1', 'a', 'mcp', 'h1', 'p1', '', 't', '2026-03-02T09:00:00Z'),
			('t2', 'a', 'cli', 'h2', 'p2', '', 't', NULL)`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err := provider.UpTo(ctx, 25); err != nil {
		t.Fatalf("up to 25: %v", err)
	}
	var got string
	if err := conn.QueryRowContext(ctx, `SELECT group_concat(id || '=' || coalesce(last_active_at, 'null'), ' ')
		FROM (SELECT * FROM users ORDER BY id)`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if want := "a=2026-03-02T09:00:00Z n=null s=2026-02-03T10:00:00Z"; got != want {
		t.Fatalf("backfill = %q, want %q", got, want)
	}
	if _, err := provider.DownTo(ctx, 24); err != nil {
		t.Fatalf("down to 24: %v", err)
	}
}

// TestSearchIndexesMigrationIndexesExistingRecipes moves a database with a
// recipe in it over 0030, so both search indexes cover every column of the
// recipes already there, folded, and rolls it back to the unfolded index.
func TestSearchIndexesMigrationIndexesExistingRecipes(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 29)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at)
			VALUES ('u1', 'u', 'U', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO recipes (id, slug, title, description, created_by, created_at, updated_by, updated_at)
			VALUES ('r1', 'r', 'Bauernbrot', 'Mit Sauerteig', 'u1', 't', 'u1', 't')`,
		`INSERT INTO ingredient_groups (id, recipe_id, position) VALUES ('g1', 'r1', 0)`,
		`INSERT INTO ingredients (id, group_id, name, position) VALUES ('i1', 'g1', 'Roggenmehl', 0), ('i2', 'g1', 'Süßrahm', 1)`,
		`INSERT INTO tags (id, name) VALUES ('t1', 'herzhaft')`,
		`INSERT INTO recipe_tags (recipe_id, tag_id) VALUES ('r1', 't1')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	count := func(table, match string) int {
		t.Helper()
		var n int
		if err := conn.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+table+` WHERE `+table+` MATCH ?`, match).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	// Matches are folded the way a search folds them: "Bauernbrot" is
	// "baurnbrot", "Süßrahm" and "Suessrahm" are "susrahm".
	for _, match := range []string{`{title} : "brot"`, `{description} : "teig"`, `{ingredients} : "mehl"`, `{ingredients} : "susrahm"`, `{tags} : "herz"`} {
		if n := count("recipes_trigram", match); n != 1 {
			t.Fatalf("recipes_trigram %s: %d hits, want 1", match, n)
		}
	}
	for _, match := range []string{`{title} : "baurnbrot"`, `{ingredients} : "susrahm"`, `{tags} : "herzhaft"`} {
		if n := count("recipes_fts", match); n != 1 {
			t.Fatalf("recipes_fts %s: %d hits, want 1", match, n)
		}
	}
	if _, err := provider.DownTo(ctx, 28); err != nil {
		t.Fatalf("down to 28: %v", err)
	}
	// Back to the unfolded index 0028 knew: "ß" kept, so "susrahm" misses.
	if n := count("recipes_fts", `{ingredients} : "susrahm"`); n != 0 {
		t.Fatalf("recipes_fts still folded after down: %d hits", n)
	}
	if n := count("recipes_fts", `{ingredients} : "roggenmehl"`); n != 1 {
		t.Fatalf("recipes_fts after down: %d hits, want 1", n)
	}
}

// TestMealPlansMigrationDownAndUp rolls 0031 back and applies it again, so
// its Down section drops the plan tables and the list entries' link column.
func TestMealPlansMigrationDownAndUp(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, goose.MaxVersion)
	objects := func() int {
		t.Helper()
		var n int
		if err := conn.QueryRowContext(ctx, `SELECT
			(SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN
				('meal_plans', 'meal_plan_members', 'meal_plan_entries', 'meal_plan_staples', 'calendar_feeds'))
			+ (SELECT COUNT(*) FROM pragma_table_info('shopping_list_entries') WHERE name = 'plan_entry_id')`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	if n := objects(); n != 6 {
		t.Fatalf("%d meal plan objects after up, want 6", n)
	}
	if _, err := provider.DownTo(ctx, 30); err != nil {
		t.Fatalf("down to 30: %v", err)
	}
	if n := objects(); n != 0 {
		t.Fatalf("%d meal plan objects left after down", n)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

// TestImageFocusMigration applies 0033 over a stored photo, which reads as
// centered, checks that the columns refuse a point outside 0..1, and rolls
// it back and forth.
func TestImageFocusMigration(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 32)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at)
			VALUES ('u1', 'u', 'U', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO recipes (id, slug, title, created_by, created_at, updated_by, updated_at)
			VALUES ('r1', 'r', 'R', 'u1', 't', 'u1', 't')`,
		`INSERT INTO images (id, recipe_id, filename, width, height, size_bytes, position, created_at)
			VALUES ('i1', 'r1', 'i1.jpg', 10, 10, 100, 0, 't')`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := provider.UpTo(ctx, 33); err != nil {
		t.Fatalf("up to 33: %v", err)
	}
	var x, y float64
	if err := conn.QueryRowContext(ctx, `SELECT focus_x, focus_y FROM images WHERE id = 'i1'`).Scan(&x, &y); err != nil {
		t.Fatal(err)
	}
	if x != 0.5 || y != 0.5 {
		t.Fatalf("focus of a stored photo = %v,%v, want 0.5,0.5", x, y)
	}
	if _, err := conn.ExecContext(ctx, `UPDATE images SET focus_y = 1.2 WHERE id = 'i1'`); err == nil {
		t.Fatal("focus_y = 1.2 was stored")
	}
	if _, err := provider.DownTo(ctx, 32); err != nil {
		t.Fatalf("down to 32: %v", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

// schema lists every table, index and trigger with its SQL, leaving out
// goose's own bookkeeping. Double quotes are dropped: a table rebuilt with
// ALTER TABLE ... RENAME keeps its quoted name in the SQL, same table.
func schema(t *testing.T, conn *sql.DB) []string {
	t.Helper()
	rows, err := conn.QueryContext(t.Context(),
		`SELECT type || ' ' || name || ': ' || replace(coalesce(sql, ''), '"', '') FROM sqlite_master
		 WHERE name NOT LIKE 'goose_%' AND name NOT LIKE 'sqlite_%' ORDER BY type, name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// TestEveryMigrationDownMatchesItsUp walks the whole chain down one migration
// at a time. After undoing down to v, the schema must equal a fresh database
// migrated only up to v: every Down section undoes exactly its Up, new
// migrations included without anyone adding them here.
func TestEveryMigrationDownMatchesItsUp(t *testing.T) {
	sources := func() []*goose.Source { _, p := openAt(t, 1); return p.ListSources() }()
	latest := sources[len(sources)-1].Version
	conn, _ := openAt(t, latest)
	for i := len(sources) - 2; i >= -1; i-- {
		v := int64(0)
		if i >= 0 {
			v = sources[i].Version
		}
		if _, err := MigrateDownTo(t.Context(), conn, v); err != nil {
			t.Fatalf("down to %d: %v", v, err)
		}
		var want []string
		if v > 0 {
			fresh, _ := openAt(t, v)
			want = schema(t, fresh)
		}
		if got := schema(t, conn); !slices.Equal(got, want) {
			t.Fatalf("down to %d leaves a schema that differs from up to %d:\n%s", v, v, schemaDiff(got, want))
		}
	}
}

// schemaDiff names the entries only one side has.
func schemaDiff(got, want []string) string {
	var out string
	for _, g := range got {
		if !slices.Contains(want, g) {
			out += "+ " + g + "\n"
		}
	}
	for _, w := range want {
		if !slices.Contains(got, w) {
			out += "- " + w + "\n"
		}
	}
	return out
}

// TestDropUnanchoredMigration clears the links and times whose word stands
// only inside a hyphenated word, and keeps the rest.
func TestDropUnanchoredMigration(t *testing.T) {
	ctx := t.Context()
	conn, provider := openAt(t, 41)
	for _, q := range []string{
		`INSERT INTO users (id, username, display_name, password_hash, role, color, locale, created_at, updated_at)
			VALUES ('u1', 'u', 'U', 'x', 'user', '#000', 'en', 't', 't')`,
		`INSERT INTO recipes (id, slug, title, created_by, created_at, updated_by, updated_at)
			VALUES ('r1', 'r1', 'R1', 'u1', 't', 'u1', 't')`,
		`INSERT INTO ingredient_groups (id, recipe_id, name, position) VALUES ('g1', 'r1', NULL, 0)`,
		`INSERT INTO ingredients (id, group_id, name, position) VALUES ('i1', 'g1', 'Zucker', 0), ('i2', 'g1', 'Milch', 1)`,
		`INSERT INTO steps (id, recipe_id, position, text) VALUES
			('s1', 'r1', 0, 'Vanillin-Zucker in die Milch rühren, 10 Minuten-Takt halten, 5 Minuten ruhen.')`,
		`INSERT INTO step_references (step_id, ingredient_id, word, position) VALUES
			('s1', 'i1', 'Zucker', 0), ('s1', 'i2', 'Milch', 1)`,
		`INSERT INTO step_times (step_id, phrase, seconds, position) VALUES
			('s1', '10 Minuten', 600, 0), ('s1', '5 Minuten', 300, 1)`,
	} {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err := provider.UpTo(ctx, 42); err != nil {
		t.Fatalf("up to 42: %v", err)
	}
	words := func(q string) string {
		t.Helper()
		var s string
		if err := conn.QueryRowContext(ctx, q).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	if got := words(`SELECT group_concat(word, ' ') FROM step_references`); got != "Milch" {
		t.Errorf("references = %q, want Milch", got)
	}
	if got := words(`SELECT group_concat(phrase, ' ') FROM step_times`); got != "5 Minuten" {
		t.Errorf("times = %q, want 5 Minuten", got)
	}
	if _, err := provider.DownTo(ctx, 40); err != nil {
		t.Fatalf("down to 40: %v", err)
	}
}
