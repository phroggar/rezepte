-- Two switches for sign-in through a provider: a first sign-in may create the
-- account, and may do so for an email the provider has not verified. Both off
-- by default; REZEPTE_OIDC_* beat them like the rest of the provider.
-- +goose Up
ALTER TABLE instance_settings ADD COLUMN oidc_create_accounts BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE instance_settings ADD COLUMN oidc_allow_unverified_email BOOLEAN NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE instance_settings DROP COLUMN oidc_allow_unverified_email;
ALTER TABLE instance_settings DROP COLUMN oidc_create_accounts;
