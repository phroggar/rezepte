-- name: InsertAIScan :exec
INSERT INTO ai_scans (id, user_id, job, result, seen, finished_at) VALUES (?, ?, ?, ?, ?, ?);

-- name: InsertAIScanPhoto :exec
INSERT INTO ai_scan_photos (scan_id, n, mime, data) VALUES (?, ?, ?, ?);

-- name: SetAIScanSeen :exec
UPDATE ai_scans SET seen = 1 WHERE id = ?;

-- name: DeleteAIScan :exec
DELETE FROM ai_scans WHERE id = ?;

-- name: DeleteAIScansFinishedBefore :exec
DELETE FROM ai_scans WHERE finished_at < ?;

-- name: ListAIScans :many
SELECT id, user_id, job, result, seen FROM ai_scans ORDER BY finished_at;

-- name: ListAIScanPhotos :many
SELECT scan_id, n, mime, data FROM ai_scan_photos ORDER BY scan_id, n;
