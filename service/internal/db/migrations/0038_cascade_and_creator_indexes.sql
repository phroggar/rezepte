-- shopping_list_items_entry_idx serves the ON DELETE CASCADE from
-- shopping_list_entries: SQLite finds an entry's items by the child column,
-- so without it every deleted entry (a removed recipe, a deleted list, a
-- purged plan entry) scanned the whole items table, ticked items included.
--
-- recipes_created_by_idx serves LatestRecipesByCreator (the people list's
-- covers) and the reassignment of an account's recipes when it is deleted
-- (docs/memory/content/architecture/data-model.mdx).
-- +goose Up
CREATE INDEX shopping_list_items_entry_idx ON shopping_list_items(entry_id);
CREATE INDEX recipes_created_by_idx ON recipes(created_by, created_at);

-- +goose Down
DROP INDEX recipes_created_by_idx;
DROP INDEX shopping_list_items_entry_idx;
