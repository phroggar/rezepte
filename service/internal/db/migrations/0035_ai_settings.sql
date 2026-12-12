-- instance_settings holds the owner's two AI models, one for text and one for
-- photos (docs/memory/content/features/ai-models.mdx). Each is an
-- OpenAI-compatible endpoint: a display name, base URL, key and model id.
-- The keys are plain text, like smtp_password: the service must send them as
-- they are. Only GetAISettings reads them.
--
-- ai_text_scans and ai_image_scans are how many jobs may run at once on each
-- model, across the whole instance (docs/memory/content/features/scan-limits.mdx).
-- 0 follows the address: one on the owner's own network, three in the cloud.
-- +goose Up
ALTER TABLE instance_settings ADD COLUMN ai_text_name TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_key TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_model TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_scans INTEGER NOT NULL DEFAULT 0 CHECK (ai_text_scans BETWEEN 0 AND 5);
ALTER TABLE instance_settings ADD COLUMN ai_image_name TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_key TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_model TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_scans INTEGER NOT NULL DEFAULT 0 CHECK (ai_image_scans BETWEEN 0 AND 5);

-- +goose Down
ALTER TABLE instance_settings DROP COLUMN ai_image_scans;
ALTER TABLE instance_settings DROP COLUMN ai_image_model;
ALTER TABLE instance_settings DROP COLUMN ai_image_key;
ALTER TABLE instance_settings DROP COLUMN ai_image_base_url;
ALTER TABLE instance_settings DROP COLUMN ai_image_name;
ALTER TABLE instance_settings DROP COLUMN ai_text_scans;
ALTER TABLE instance_settings DROP COLUMN ai_text_model;
ALTER TABLE instance_settings DROP COLUMN ai_text_key;
ALTER TABLE instance_settings DROP COLUMN ai_text_base_url;
ALTER TABLE instance_settings DROP COLUMN ai_text_name;
