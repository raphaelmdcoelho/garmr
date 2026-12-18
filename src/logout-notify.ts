import type { DatabaseSync } from "node:sqlite";
import { open } from "./secret-box.js";

/**
 * Tells every Client App with a logout URL that a User's Garmr session ended, so it can end its own sessions for them.
 * The app is authenticated the other way round: Garmr proves itself with the app's own client credentials (HTTP Basic).
 * Best effort: a down or refusing app never blocks signing out (the Launcher's fresh sign-in is the second line of defence).
 * shortcut: not the OIDC back-channel logout_token (a signed JWT), because both apps are ours and already hold the secret;
 * switch if a third-party app ever needs to be a Client App.
 */
export async function notifyLogout(db: DatabaseSync, secretKey: Buffer, userId: number | bigint) {
  const apps = db
    .prepare("SELECT client_id, secret_enc, logout_url FROM client_apps WHERE logout_url IS NOT NULL AND secret_enc IS NOT NULL")
    .all() as { client_id: string; secret_enc: string; logout_url: string }[];
  await Promise.all(
    apps.map(async (app) => {
      try {
        const res = await fetch(app.logout_url, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            authorization: `Basic ${Buffer.from(`${app.client_id}:${open(secretKey, app.secret_enc)}`).toString("base64")}`,
          },
          body: new URLSearchParams({ sub: String(userId) }),
          redirect: "manual",
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) console.error(`Logout notice to ${app.logout_url} answered ${res.status}`);
      } catch (err) {
        console.error(`Logout notice to ${app.logout_url} failed`, err);
      }
    }),
  );
}
