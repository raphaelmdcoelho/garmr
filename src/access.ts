import type { DatabaseSync } from "node:sqlite";
import { recordAudit } from "./audit.js";
import type { Clock } from "./clock.js";
import { transaction } from "./db.js";

/** Whether a User may open a Client App. Always read live, so a grant or revoke applies on the next call. */
export const hasAccess = (db: DatabaseSync, userId: number, clientAppId: number) =>
  db.prepare("SELECT 1 FROM access WHERE user_id = ? AND client_app_id = ?").get(userId, clientAppId) !== undefined;

/** Replaces the set of Client Apps a User may open and audits each grant and revoke. Returns false if there is no such User. */
export function setAccess(db: DatabaseSync, userId: number, clientAppIds: number[], actor: string, now: Clock = Date.now) {
  return transaction(db, () => {
    const user = db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as { email: string } | undefined;
    if (!user) return false;
    const before = accessFor(db, userId);
    // Unknown app ids are ignored: only real Client Apps are looked up.
    const wanted = new Map(
      clientAppIds.flatMap((id) => {
        const app = db.prepare("SELECT name FROM client_apps WHERE id = ?").get(id) as { name: string } | undefined;
        return app ? [[id, app.name] as const] : [];
      }),
    );
    for (const [id, name] of wanted) {
      if (before.has(id)) continue;
      db.prepare("INSERT INTO access (user_id, client_app_id) VALUES (?, ?)").run(userId, id);
      recordAudit(db, now, actor, "access.grant", `${user.email} → ${name}`);
    }
    for (const id of before) {
      if (wanted.has(id)) continue;
      const { name } = db.prepare("SELECT name FROM client_apps WHERE id = ?").get(id) as { name: string };
      db.prepare("DELETE FROM access WHERE user_id = ? AND client_app_id = ?").run(userId, id);
      recordAudit(db, now, actor, "access.revoke", `${user.email} → ${name}`);
    }
    return true;
  });
}

/** The ids of the Client Apps a User may open. */
export const accessFor = (db: DatabaseSync, userId: number) =>
  new Set(db.prepare("SELECT client_app_id FROM access WHERE user_id = ?").all(userId).map((r) => Number(r.client_app_id)));

/** Like `hasAccess`, but for a Client App's public client_id (what OIDC requests carry). */
export const hasAccessToClient = (db: DatabaseSync, userId: number, clientId: string) =>
  db
    .prepare("SELECT 1 FROM access a JOIN client_apps c ON c.id = a.client_app_id WHERE a.user_id = ? AND c.client_id = ?")
    .get(userId, clientId) !== undefined;
