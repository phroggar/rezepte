// Package db opens the SQLite database and applies embedded migrations.
package db

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"time"

	"github.com/pressly/goose/v3"
	"modernc.org/sqlite" // also registers the "sqlite" driver
	sqlite3 "modernc.org/sqlite/lib"

	"github.com/s-frei/rezepte/service/internal/db/migrations"
)

//go:embed migrations/*.sql
var sqlMigrations embed.FS

// Open opens (and creates if needed) the SQLite database at path with the
// pragmas the service relies on: WAL, busy timeout, foreign keys, recursive
// triggers.
func Open(ctx context.Context, path string) (*sql.DB, error) {
	// recursive_triggers is what makes SQLite fire BEFORE DELETE triggers for
	// the delete half of a REPLACE conflict. Without it an INSERT OR REPLACE
	// on the owner's row is neither a DELETE nor an UPDATE as far as the
	// superadmin triggers are concerned, and it is the one statement that
	// would otherwise walk past both of them.
	dsn := "file:" + path +
		"?_pragma=journal_mode(WAL)" +
		"&_pragma=busy_timeout(5000)" +
		"&_pragma=foreign_keys(ON)" +
		"&_pragma=recursive_triggers(ON)" +
		"&_pragma=synchronous(NORMAL)" +
		"&_txlock=immediate"
	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %s: %w", path, err)
	}
	if err := conn.PingContext(ctx); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("ping sqlite %s: %w", path, err)
	}
	return conn, nil
}

// NewerError is returned when the database carries a migration this binary
// does not have: a newer Rezepte ran on it, and this one would start on a
// schema it does not know.
type NewerError struct {
	Database, Known int64
}

func (e *NewerError) Error() string {
	return fmt.Sprintf("the database is at migration %d, but this Rezepte knows migrations only up to %d: "+
		"a newer version has run on it. Start that version again, or run it once with "+
		"--migrate-down-to %d and then start this one, or restore a backup made with this version",
		e.Database, e.Known, e.Known)
}

func newProvider(conn *sql.DB) (*goose.Provider, error) {
	fsys, err := fs.Sub(sqlMigrations, "migrations")
	if err != nil {
		return nil, fmt.Errorf("migrations fs: %w", err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, conn, fsys, goose.WithGoMigrations(migrations.Go()...))
	if err != nil {
		return nil, fmt.Errorf("goose provider: %w", err)
	}
	return provider, nil
}

// versions returns the database's migration and the newest one embedded,
// failing with a *NewerError when the database is ahead.
func versions(ctx context.Context, provider *goose.Provider) (current, known int64, err error) {
	current, err = provider.GetDBVersion(ctx)
	if err != nil {
		return 0, 0, fmt.Errorf("read database version: %w", err)
	}
	sources := provider.ListSources()
	known = sources[len(sources)-1].Version
	if current > known {
		return current, known, &NewerError{Database: current, Known: known}
	}
	return current, known, nil
}

// Migrate applies all pending embedded migrations. It refuses a database a
// newer version has migrated, before touching it.
func Migrate(ctx context.Context, conn *sql.DB) error {
	provider, err := newProvider(conn)
	if err != nil {
		return err
	}
	if _, _, err := versions(ctx, provider); err != nil {
		return err
	}
	results, err := provider.Up(ctx)
	if err != nil {
		return fmt.Errorf("apply migrations: %w", err)
	}
	if len(results) > 0 {
		slog.InfoContext(ctx, "db: migrated", "applied", len(results), "version", results[len(results)-1].Source.Version)
	}
	return nil
}

// MigrateDownTo rolls the database back until version is its newest
// migration, and returns the migrations it undid, newest first. Undoing a
// migration drops what it added, with the data in it.
func MigrateDownTo(ctx context.Context, conn *sql.DB, version int64) ([]int64, error) {
	provider, err := newProvider(conn)
	if err != nil {
		return nil, err
	}
	current, known, err := versions(ctx, provider)
	if err != nil {
		return nil, err
	}
	if version < 0 || version > known {
		return nil, fmt.Errorf("migrate down to %d: choose a migration from 0 to %d", version, known)
	}
	if version >= current {
		return nil, nil
	}
	results, err := provider.DownTo(ctx, version)
	// On a failure goose returns no results; what it undid before that sits in
	// the PartialError, and the operator needs it to know where the database is.
	if partial, ok := errors.AsType[*goose.PartialError](err); ok {
		results = partial.Applied
	}
	undone := make([]int64, 0, len(results))
	for _, r := range results {
		undone = append(undone, r.Source.Version)
	}
	if err != nil {
		return undone, fmt.Errorf("migrate down to %d: %w", version, err)
	}
	return undone, nil
}

// FormatTime renders t as the RFC 3339 UTC string stored in the database.
func FormatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

// ParseTime parses a timestamp written by FormatTime.
func ParseTime(s string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("parse time %q: %w", s, err)
	}
	return t, nil
}

// Conv converts an optional integer between the width a domain type carries
// and the one sqlc generates for a nullable column; nil stays nil.
func Conv[To, From int | int64](p *From) *To {
	if p == nil {
		return nil
	}
	return new(To(*p))
}

// IsForeignKeyViolation reports whether err is a SQLite FOREIGN KEY
// constraint failure, such as an insert for a user who is already gone.
func IsForeignKeyViolation(err error) bool {
	var serr *sqlite.Error
	return errors.As(err, &serr) && serr.Code() == sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY
}

// IsUniqueViolation reports whether err is a SQLite UNIQUE constraint
// failure, such as an insert of a username or a share that already exists.
func IsUniqueViolation(err error) bool {
	var serr *sqlite.Error
	return errors.As(err, &serr) && serr.Code() == sqlite3.SQLITE_CONSTRAINT_UNIQUE
}
