-- A setup link an admin issued for someone else outlives that admin's
-- account: setup_links.created_by becomes nullable with ON DELETE SET NULL,
-- so deleting an admin no longer kills the invitations they handed out
-- (docs/memory/content/features/users-and-auth.mdx). A link whose issuer is
-- gone has no inviter to tell when it is used. SQLite cannot change a
-- foreign key in place, so the table is rebuilt; nothing references it,
-- but the trigger on users that closes reset links names it, and a rename
-- fails while that trigger points at a missing table, so it is dropped and
-- created again around the rebuild.
-- Down puts the account itself in as the issuer of an orphaned link, which
-- keeps the link and tells nobody, as before.
-- +goose Up
DROP TRIGGER users_change_closes_reset_link;
CREATE TABLE setup_links_new (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sent_to    TEXT NOT NULL DEFAULT '',
    purpose    TEXT NOT NULL DEFAULT 'setup' CHECK (purpose IN ('setup', 'reset'))
);
INSERT INTO setup_links_new (id, user_id, created_by, expires_at, created_at, sent_to, purpose)
SELECT id, user_id, created_by, expires_at, created_at, sent_to, purpose FROM setup_links;
DROP TABLE setup_links;
ALTER TABLE setup_links_new RENAME TO setup_links;
CREATE UNIQUE INDEX setup_links_user_idx ON setup_links(user_id);
-- +goose StatementBegin
CREATE TRIGGER users_change_closes_reset_link AFTER UPDATE OF email, password_hash ON users
WHEN lower(OLD.email) IS NOT lower(NEW.email) OR OLD.password_hash IS NOT NEW.password_hash
BEGIN
    DELETE FROM setup_links WHERE user_id = NEW.id AND purpose = 'reset';
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER users_change_closes_reset_link;
CREATE TABLE setup_links_new (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
, sent_to TEXT NOT NULL DEFAULT '', purpose TEXT NOT NULL DEFAULT 'setup' CHECK (purpose IN ('setup', 'reset')));
INSERT INTO setup_links_new (id, user_id, created_by, expires_at, created_at, sent_to, purpose)
SELECT id, user_id, COALESCE(created_by, user_id), expires_at, created_at, sent_to, purpose FROM setup_links;
DROP TABLE setup_links;
ALTER TABLE setup_links_new RENAME TO setup_links;
CREATE UNIQUE INDEX setup_links_user_idx ON setup_links(user_id);
-- +goose StatementBegin
CREATE TRIGGER users_change_closes_reset_link AFTER UPDATE OF email, password_hash ON users
WHEN lower(OLD.email) IS NOT lower(NEW.email) OR OLD.password_hash IS NOT NEW.password_hash
BEGIN
    DELETE FROM setup_links WHERE user_id = NEW.id AND purpose = 'reset';
END;
-- +goose StatementEnd
