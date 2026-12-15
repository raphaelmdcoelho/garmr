CREATE TABLE oidc_keys (
  id INTEGER PRIMARY KEY,
  jwk_enc TEXT NOT NULL -- private JWK, sealed with the server key
);
