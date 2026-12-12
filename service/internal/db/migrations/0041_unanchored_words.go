// Package migrations holds the migrations SQL cannot express; the SQL ones
// beside them are embedded by package db. Both share one numbering: a Go
// file and a SQL file of the same number fail the start loudly.
package migrations

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/pressly/goose/v3"

	"github.com/s-frei/rezepte/service/internal/wholeword"
)

// Go returns the Go migrations, for goose.WithGoMigrations.
func Go() []*goose.Migration {
	return []*goose.Migration{
		// 0041: a hyphen between two letters joins them into one word, so a
		// link, time or photo phrase saved inside one ("Zucker" in
		// "Vanillin-Zucker") no longer finds its word. Saving such a recipe
		// back unchanged would be refused, so they go. Down keeps nothing to
		// restore: the rows are gone, and the older rule never needed them.
		goose.NewGoMigration(41, &goose.GoFunc{RunTx: dropUnanchored}, nil),
	}
}

// anchored names each table whose rows are anchored to a word of a step's
// text, with the column holding that word.
var anchored = []struct{ table, column string }{
	{"step_references", "word"},
	{"step_times", "phrase"},
	{"step_photos", "phrase"},
}

// dropUnanchored deletes every anchored row whose word no longer stands as
// a whole word in its step's text.
func dropUnanchored(ctx context.Context, tx *sql.Tx) error {
	for _, a := range anchored {
		rows, err := tx.QueryContext(ctx, fmt.Sprintf(
			`SELECT a.step_id, a.%s, s.text FROM %s a JOIN steps s ON s.id = a.step_id`, a.column, a.table))
		if err != nil {
			return fmt.Errorf("read %s: %w", a.table, err)
		}
		type key struct{ step, word string }
		var stale []key
		for rows.Next() {
			var k key
			var text string
			if err := rows.Scan(&k.step, &k.word, &text); err != nil {
				_ = rows.Close()
				return fmt.Errorf("scan %s: %w", a.table, err)
			}
			if !wholeword.Contains(text, k.word) {
				stale = append(stale, k)
			}
		}
		if err := rows.Close(); err != nil {
			return fmt.Errorf("read %s: %w", a.table, err)
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("read %s: %w", a.table, err)
		}
		for _, k := range stale {
			if _, err := tx.ExecContext(ctx, fmt.Sprintf(
				`DELETE FROM %s WHERE step_id = ? AND %s = ?`, a.table, a.column), k.step, k.word); err != nil {
				return fmt.Errorf("delete from %s: %w", a.table, err)
			}
		}
	}
	return nil
}
