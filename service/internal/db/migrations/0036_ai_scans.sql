-- Finished AI jobs, photo scans and refines, kept for 7 days so a restart
-- loses none (docs/memory/content/features/scan-jobs.mdx). Running jobs stay
-- in memory only. job is the job as list-recipe-scans answers it (JSON),
-- result a scan's create-recipe-draft JSON or a refine's result ('' for a
-- failed job), and a scan's pages are kept whole as uploaded, for the
-- gallery and a retry.
-- +goose Up
CREATE TABLE ai_scans (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job         TEXT NOT NULL,
    result      TEXT NOT NULL DEFAULT '',
    seen        INTEGER NOT NULL DEFAULT 0,
    finished_at TEXT NOT NULL
);

-- The prune deletes by age.
CREATE INDEX ai_scans_finished_idx ON ai_scans(finished_at);

CREATE TABLE ai_scan_photos (
    scan_id TEXT NOT NULL REFERENCES ai_scans(id) ON DELETE CASCADE,
    n       INTEGER NOT NULL,
    mime    TEXT NOT NULL,
    data    BLOB NOT NULL,
    PRIMARY KEY (scan_id, n)
);

-- +goose Down
DROP TABLE ai_scan_photos;
DROP INDEX ai_scans_finished_idx;
DROP TABLE ai_scans;
