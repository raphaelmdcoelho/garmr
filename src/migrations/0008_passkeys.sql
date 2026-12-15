CREATE TABLE passkeys (
  id TEXT PRIMARY KEY, -- credential id, base64url
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT, -- JSON array
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- One-time challenges handed out for a registration or sign-in; deleted when used.
CREATE TABLE webauthn_challenges (
  challenge TEXT PRIMARY KEY,
  kind TEXT NOT NULL, -- 'register' or 'signin'
  user_id INTEGER, -- the registering User; null for sign-in
  expires_at INTEGER NOT NULL
);
CREATE INDEX webauthn_challenges_expires ON webauthn_challenges (expires_at);
