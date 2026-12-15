import type { DatabaseSync } from "node:sqlite";
import { recordAudit } from "./audit.js";
import { transaction } from "./db.js";
import { hashToken, newToken } from "./tokens.js";

export type Clock = () => number;

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Issues a fresh Invite for a User, replacing any unused one, and returns its link path. */
export function issueInvite(db: DatabaseSync, userId: number | bigint, now: Clock = Date.now): string {
  const token = newToken();
  transaction(db, () => {
    db.prepare("DELETE FROM invites WHERE user_id = ? AND used_at IS NULL").run(userId);
    db.prepare("INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(token),
      userId,
      now() + INVITE_TTL_MS,
    );
  });
  return `/invite/${token}`;
}

/** Creates a User with no password and returns their id and Invite link path. */
export function createUser(db: DatabaseSync, email: string, isAdmin: boolean, now: Clock = Date.now) {
  return transaction(db, () => {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO users (email, is_admin, created_at) VALUES (?, ?, ?)")
      .run(email, isAdmin ? 1 : 0, now());
    return { userId: Number(lastInsertRowid), invitePath: issueInvite(db, lastInsertRowid, now) };
  });
}

/** Creates an Admin without a password and returns the path of their Invite link. */
export const createAdmin = (db: DatabaseSync, email: string, now: Clock = Date.now) =>
  transaction(db, () => {
    const { invitePath } = createUser(db, email, true, now);
    recordAudit(db, now, "cli", "admin.create", email);
    return invitePath;
  });
