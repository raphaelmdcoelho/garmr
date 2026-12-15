CREATE TABLE access (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_app_id INTEGER NOT NULL REFERENCES client_apps(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, client_app_id)
);
