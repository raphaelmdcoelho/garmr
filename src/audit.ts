import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.js";

export type AuditAction = "user.create" | "admin.create" | "invite.reissue" | "invite.delete" | "client.create" | "client.update" | "client.delete" | "access.grant" | "access.revoke";

export interface AuditEntry {
  at: number;
  actor: string;
  action: AuditAction;
  target: string | null;
}

/** Appends an entry. Call it inside the same transaction as the action it records. */
export function recordAudit(db: DatabaseSync, now: Clock, actor: string, action: AuditAction, target: string | null) {
  db.prepare("INSERT INTO audit_log (at, actor, action, target) VALUES (?, ?, ?, ?)").run(now(), actor, action, target);
}

export function latestAudit(db: DatabaseSync, limit = 200): AuditEntry[] {
  return db
    .prepare("SELECT at, actor, action, target FROM audit_log ORDER BY id DESC LIMIT ?")
    .all(limit) as unknown as AuditEntry[];
}
