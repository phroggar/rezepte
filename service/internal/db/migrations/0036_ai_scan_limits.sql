-- How many scans may run at once on each AI model, across the whole instance
-- (docs/memory/content/features/photo-scan.mdx). 0 follows the address: one
-- on the owner's own network, three in the cloud.
-- +goose Up
ALTER TABLE instance_settings ADD COLUMN ai_text_scans INTEGER NOT NULL DEFAULT 0 CHECK (ai_text_scans BETWEEN 0 AND 5);
ALTER TABLE instance_settings ADD COLUMN ai_image_scans INTEGER NOT NULL DEFAULT 0 CHECK (ai_image_scans BETWEEN 0 AND 5);

-- +goose Down
ALTER TABLE instance_settings DROP COLUMN ai_image_scans;
ALTER TABLE instance_settings DROP COLUMN ai_text_scans;
