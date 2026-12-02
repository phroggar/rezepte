// Command copymessages copies the mail_* keys of frontend/messages into
// internal/mail/messages and the AI prompt keys into internal/ai/messages,
// because go:embed cannot reach outside the module.
// `mise run //service:generate` runs it; messages_test.go fails on drift.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/mail"
)

func main() {
	for to, filter := range map[string]func([]byte) (map[string]string, error){
		"internal/mail/messages": mail.FilterCatalog,
		"internal/ai/messages":   ai.FilterCatalog,
	} {
		if err := run("../frontend/messages", to, filter); err != nil {
			fmt.Fprintln(os.Stderr, "copymessages:", err)
			os.Exit(1)
		}
	}
}

func run(from, to string, filter func([]byte) (map[string]string, error)) error {
	files, err := filepath.Glob(filepath.Join(from, "*.json"))
	if err != nil {
		return fmt.Errorf("list catalogs: %w", err)
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			return fmt.Errorf("read %s: %w", f, err)
		}
		keys, err := filter(raw)
		if err != nil {
			return fmt.Errorf("%s: %w", f, err)
		}
		out, err := json.MarshalIndent(keys, "", "\t")
		if err != nil {
			return fmt.Errorf("encode %s: %w", f, err)
		}
		if err := os.WriteFile(filepath.Join(to, filepath.Base(f)), append(out, '\n'), 0o644); err != nil { //nolint:gosec // a checked-in source file, not a secret
			return fmt.Errorf("write %s: %w", f, err)
		}
	}
	return nil
}
