-- Where the Launcher sends a User to start a fresh sign-in at the app, and where Garmr tells the app a User signed out.
-- Both are optional and must share an origin with one of the app's redirect URLs.
ALTER TABLE client_apps ADD COLUMN login_url TEXT;
ALTER TABLE client_apps ADD COLUMN logout_url TEXT;
