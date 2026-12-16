-- node-oidc-provider's sessions, grants, codes and tokens (everything except Client records).
CREATE TABLE oidc_state (
  model TEXT NOT NULL,
  id TEXT NOT NULL, -- sha256 of the provider's id, which for codes and tokens is the secret itself
  payload_enc TEXT NOT NULL, -- JSON, sealed with the server key: it holds live tokens
  uid TEXT,
  user_code TEXT,
  grant_id TEXT,
  expires_at INTEGER, -- ms since epoch; NULL = never
  PRIMARY KEY (model, id)
);
CREATE INDEX oidc_state_uid ON oidc_state (uid);
CREATE INDEX oidc_state_user_code ON oidc_state (user_code);
CREATE INDEX oidc_state_grant ON oidc_state (grant_id);
CREATE INDEX oidc_state_expires ON oidc_state (expires_at);
