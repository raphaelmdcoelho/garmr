-- Client secrets are now stored encrypted (node-oidc-provider needs the plaintext to check them).
-- Apps registered before this have no secret_enc and cannot sign Users in until re-registered.
ALTER TABLE client_apps ADD COLUMN secret_enc TEXT;
ALTER TABLE client_apps DROP COLUMN secret_hash;
-- Shown to Client Apps as the `name` claim; falls back to the email when unset.
ALTER TABLE users ADD COLUMN name TEXT;
