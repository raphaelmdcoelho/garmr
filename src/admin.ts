import type { DatabaseSync } from "node:sqlite";
import { recordAudit } from "./audit.js";
import type { Clock } from "./clock.js";
import { transaction } from "./db.js";
import { hashToken, newToken } from "./tokens.js";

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

/** Creates a User with no password, audits it, and returns their id and Invite link path. */
export function createUser(db: DatabaseSync, email: string, isAdmin: boolean, actor: string, now: Clock = Date.now) {
  return transaction(db, () => {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO users (email, is_admin, created_at) VALUES (?, ?, ?)")
      .run(email, isAdmin ? 1 : 0, now());
    recordAudit(db, now, actor, isAdmin ? "admin.create" : "user.create", email);
    return { userId: Number(lastInsertRowid), invitePath: issueInvite(db, lastInsertRowid, now) };
  });
}

/** Issues a replacement Invite for an existing User and audits it. Returns undefined if there is no such User. */
export function reissueInvite(db: DatabaseSync, userId: number, actor: string, now: Clock = Date.now) {
  return transaction(db, () => {
    const user = db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as { email: string } | undefined;
    if (!user) return undefined;
    recordAudit(db, now, actor, "invite.reissue", user.email);
    return { email: user.email, invitePath: issueInvite(db, userId, now) };
  });
}

/** Deletes a User who has not yet set a password (an Invite issued by mistake) and audits it. Returns false if there is no such User or they are already active. */
export function deleteInvitedUser(db: DatabaseSync, userId: number, actor: string, now: Clock = Date.now): boolean {
  return transaction(db, () => {
    const user = db.prepare("SELECT email FROM users WHERE id = ? AND password_hash IS NULL").get(userId) as { email: string } | undefined;
    if (!user) return false;
    db.prepare("DELETE FROM invites WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    recordAudit(db, now, actor, "invite.delete", user.email);
    return true;
  });
}

/** Creates an Admin without a password (the CLI's create-admin) and returns the path of their Invite link. */
export const createAdmin = (db: DatabaseSync, email: string, now: Clock = Date.now) =>
  createUser(db, email, true, "cli", now).invitePath;
