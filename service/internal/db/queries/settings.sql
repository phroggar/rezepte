-- name: GetInstanceSettings :one
-- Lists its columns so the link preview key never rides along.
SELECT recipes_locked_by_default, link_previews, link_preview_minutes,
       public_shares, public_share_default_days, public_share_max_days,
       public_share_attribution, public_share_sharer, recipe_digest_hour
FROM instance_settings WHERE id = 1;

-- name: SetRecipesLockedByDefault :exec
UPDATE instance_settings SET recipes_locked_by_default = ? WHERE id = 1;

-- name: GetLinkPreviewKey :one
SELECT link_preview_key FROM instance_settings WHERE id = 1;

-- name: SetLinkPreviews :exec
UPDATE instance_settings SET link_previews = ? WHERE id = 1;

-- name: SetLinkPreviewMinutes :exec
UPDATE instance_settings SET link_preview_minutes = ? WHERE id = 1;

-- name: SetPublicShares :exec
UPDATE instance_settings SET public_shares = ? WHERE id = 1;

-- name: SetPublicShareAttribution :exec
UPDATE instance_settings SET public_share_attribution = ? WHERE id = 1;

-- name: SetPublicShareSharer :exec
UPDATE instance_settings SET public_share_sharer = ? WHERE id = 1;

-- Both lifetime columns at once: a maximum that lowers the default has to
-- land with it, in the one statement, or a reader between the two writes
-- could see a default the new maximum already forbids.
-- name: SetShareLifetimes :exec
UPDATE instance_settings
SET public_share_default_days = ?, public_share_max_days = ?
WHERE id = 1;

-- name: GetMailSettings :one
SELECT smtp_host, smtp_port, smtp_security, smtp_username, smtp_password,
       smtp_from, smtp_from_name
FROM instance_settings WHERE id = 1;

-- name: SetMailSettings :exec
UPDATE instance_settings
SET smtp_host = ?, smtp_port = ?, smtp_security = ?, smtp_username = ?,
    smtp_password = ?, smtp_from = ?, smtp_from_name = ?
WHERE id = 1;

-- name: ClearMailSettings :exec
UPDATE instance_settings
SET smtp_host = '', smtp_port = 587, smtp_security = 'starttls',
    smtp_username = '', smtp_password = '', smtp_from = '', smtp_from_name = 'Rezepte'
WHERE id = 1;

-- name: SetRecipeDigestHour :exec
UPDATE instance_settings SET recipe_digest_hour = ? WHERE id = 1;

-- name: GetRecipeDigestState :one
SELECT recipe_digest_hour, recipe_digest_last_day FROM instance_settings WHERE id = 1;

-- Claims the day's digest run: one row changes only for the first caller
-- that day, so a second run (a restart, two ticks) changes none.
-- name: ClaimRecipeDigestDay :execrows
UPDATE instance_settings SET recipe_digest_last_day = sqlc.arg(day)
WHERE id = 1 AND recipe_digest_last_day != sqlc.arg(day);

-- name: GetOIDCSettings :one
SELECT oidc_issuer, oidc_client_id, oidc_client_secret, oidc_name,
       oidc_create_accounts, oidc_allow_unverified_email
FROM instance_settings WHERE id = 1;

-- name: SetOIDCSettings :exec
UPDATE instance_settings
SET oidc_issuer = ?, oidc_client_id = ?, oidc_client_secret = ?, oidc_name = ?,
    oidc_create_accounts = ?, oidc_allow_unverified_email = ?
WHERE id = 1;

-- name: ClearOIDCSettings :exec
UPDATE instance_settings
SET oidc_issuer = '', oidc_client_id = '', oidc_client_secret = '', oidc_name = '',
    oidc_create_accounts = 0, oidc_allow_unverified_email = 0
WHERE id = 1;

-- The one query that reads the AI keys.
-- name: GetAISettings :one
SELECT ai_text_name, ai_text_base_url, ai_text_key, ai_text_model, ai_text_scans,
       ai_image_name, ai_image_base_url, ai_image_key, ai_image_model, ai_image_scans
FROM instance_settings WHERE id = 1;

-- name: UpdateAITextModel :exec
UPDATE instance_settings
SET ai_text_name = ?, ai_text_base_url = ?, ai_text_key = ?, ai_text_model = ?, ai_text_scans = ?
WHERE id = 1;

-- name: UpdateAIImageModel :exec
UPDATE instance_settings
SET ai_image_name = ?, ai_image_base_url = ?, ai_image_key = ?, ai_image_model = ?, ai_image_scans = ?
WHERE id = 1;

-- name: ClearAITextModel :exec
UPDATE instance_settings
SET ai_text_name = '', ai_text_base_url = '', ai_text_key = '', ai_text_model = '', ai_text_scans = 0
WHERE id = 1;

-- name: ClearAIImageModel :exec
UPDATE instance_settings
SET ai_image_name = '', ai_image_base_url = '', ai_image_key = '', ai_image_model = '', ai_image_scans = 0
WHERE id = 1;
