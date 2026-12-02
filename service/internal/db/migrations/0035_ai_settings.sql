-- instance_settings holds the owner's two AI models, one for text and one for
-- photos (docs/memory/content/features/photo-scan.mdx). Each is an
-- OpenAI-compatible endpoint: a display name, base URL, key and model id.
-- The keys are plain text, like smtp_password: the service must send them as
-- they are. Only GetAISettings reads them.
-- +goose Up
ALTER TABLE instance_settings ADD COLUMN ai_text_name TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_key TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_text_model TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_name TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_key TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN ai_image_model TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE instance_settings DROP COLUMN ai_image_model;
ALTER TABLE instance_settings DROP COLUMN ai_image_key;
ALTER TABLE instance_settings DROP COLUMN ai_image_base_url;
ALTER TABLE instance_settings DROP COLUMN ai_image_name;
ALTER TABLE instance_settings DROP COLUMN ai_text_model;
ALTER TABLE instance_settings DROP COLUMN ai_text_key;
ALTER TABLE instance_settings DROP COLUMN ai_text_base_url;
ALTER TABLE instance_settings DROP COLUMN ai_text_name;
