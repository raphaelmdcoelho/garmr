import type { DatabaseSync } from "node:sqlite";
import { hashToken, newToken } from "./tokens.js";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Creates an Admin without a password and returns the path of their Invite link. */
export function createAdmin(db: DatabaseSync, email: string): string {
  const now = Date.now();
  const token = newToken();
  db.exec("BEGIN");
  try {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO users (email, is_admin, created_at) VALUES (?, 1, ?)")
      .run(email, now);
    db.prepare("INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(token),
      lastInsertRowid,
      now + INVITE_TTL_MS,
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return `/invite/${token}`;
}
