import type { FastifyReply, FastifyRequest } from "fastify";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.js";
import { hashToken, newToken } from "./tokens.js";

const COOKIE = "garmr_session";
const TTL_MS = 8 * 60 * 60 * 1000;

export interface SessionUser {
  id: number;
  email: string;
  name: string | null;
  isAdmin: boolean;
}

const setCookie = (reply: FastifyReply, value: string, maxAgeSeconds: number) =>
  reply.header("set-cookie", `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`);

/** Anything with request headers: a Fastify request, or the raw one the OIDC provider hands out. */
type WithHeaders = Pick<IncomingMessage, "headers">;

function tokenFrom(req: WithHeaders): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
}

export function startSession(db: DatabaseSync, reply: FastifyReply, userId: number | bigint, now: Clock) {
  const token = newToken();
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    hashToken(token),
    userId,
    now() + TTL_MS,
  );
  setCookie(reply, token, TTL_MS / 1000);
}

export function endSession(db: DatabaseSync, req: FastifyRequest, reply: FastifyReply) {
  const token = tokenFrom(req);
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  setCookie(reply, "", 0);
}

/** Ends every session of a User, e.g. when their credentials are reset. */
export function endSessionsFor(db: DatabaseSync, userId: number | bigint) {
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

/** The signed-in User for this request, or undefined. Reuse this for any route that needs one. */
export function currentUser(db: DatabaseSync, req: WithHeaders, now: Clock): SessionUser | undefined {
  const token = tokenFrom(req);
  if (!token) return undefined;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(hashToken(token), now()) as { id: number; email: string; name: string | null; is_admin: number } | undefined;
  return row && { id: row.id, email: row.email, name: row.name, isAdmin: row.is_admin === 1 };
}
