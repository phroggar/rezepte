-- Recipe blocks left without items and without a plan link serve nobody;
-- the shopping service now deletes them as they empty. This clears the ones
-- left from before.
-- +goose Up
DELETE FROM shopping_list_entries WHERE plan_entry_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM shopping_list_items i WHERE i.entry_id = shopping_list_entries.id);

-- +goose Down
-- The deleted blocks held nothing and cannot come back.
SELECT 1;
