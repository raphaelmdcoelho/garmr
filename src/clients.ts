import type { DatabaseSync } from "node:sqlite";
import { recordAudit } from "./audit.js";
import type { Clock } from "./clock.js";
import { transaction } from "./db.js";
import { seal } from "./secret-box.js";
import { newToken } from "./tokens.js";

export interface ClientApp {
  id: number;
  clientId: string;
  name: string;
  redirectUris: string[];
  /** Where the Launcher opens the app (it starts a fresh sign-in there); the app's origin when unset. */
  loginUrl: string | null;
  /** Where Garmr tells the app a User signed out; nothing is sent when unset. */
  logoutUrl: string | null;
  /** False for apps registered before secrets were stored encrypted: they cannot sign anyone in until re-registered. */
  hasSecret: boolean;
}

export interface ClientUrls {
  loginUrl: string | null;
  logoutUrl: string | null;
}

/** Registers a Client App and audits it. The secret is returned here once; it is stored encrypted with the server key. */
export function createClient(db: DatabaseSync, name: string, redirectUris: string[], urls: ClientUrls, actor: string, secretKey: Buffer, now: Clock = Date.now) {
  const clientId = newToken();
  const secret = newToken();
  transaction(db, () => {
    db.prepare("INSERT INTO client_apps (client_id, name, secret_enc, redirect_uris, login_url, logout_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      clientId,
      name,
      seal(secretKey, secret),
      JSON.stringify(redirectUris),
      urls.loginUrl,
      urls.logoutUrl,
      now(),
    );
    recordAudit(db, now, actor, "client.create", name);
  });
  return { clientId, secret };
}

export function listClients(db: DatabaseSync): ClientApp[] {
  return db
    .prepare("SELECT id, client_id, name, redirect_uris, login_url, logout_url, secret_enc IS NOT NULL AS has_secret FROM client_apps ORDER BY id")
    .all()
    .map((r) => ({ id: Number(r.id), clientId: String(r.client_id), name: String(r.name), redirectUris: JSON.parse(String(r.redirect_uris)), loginUrl: (r.login_url as string | null) ?? null, logoutUrl: (r.logout_url as string | null) ?? null, hasSecret: r.has_secret === 1 }));
}

/** Renames a Client App and replaces its redirect URLs, keeping its secret, and audits it. Returns false if there is no such app. */
export function updateClient(db: DatabaseSync, id: number, name: string, redirectUris: string[], urls: ClientUrls, actor: string, now: Clock = Date.now) {
  return transaction(db, () => {
    const { changes } = db.prepare("UPDATE client_apps SET name = ?, redirect_uris = ?, login_url = ?, logout_url = ? WHERE id = ?").run(name, JSON.stringify(redirectUris), urls.loginUrl, urls.logoutUrl, id);
    if (changes) recordAudit(db, now, actor, "client.update", name);
    return changes > 0;
  });
}

/** Deletes a Client App and audits it. Returns false if there is no such app. */
export function deleteClient(db: DatabaseSync, id: number, actor: string, now: Clock = Date.now) {
  return transaction(db, () => {
    const app = db.prepare("SELECT name FROM client_apps WHERE id = ?").get(id) as { name: string } | undefined;
    if (!app) return false;
    db.prepare("DELETE FROM client_apps WHERE id = ?").run(id);
    recordAudit(db, now, actor, "client.delete", app.name);
    return true;
  });
}
