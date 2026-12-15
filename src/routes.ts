import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./admin.js";
import { transaction } from "./db.js";
import { dummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "./password.js";
import { currentUser, endSession, endSessionsFor, startSession } from "./session.js";
import { FAIL_WINDOW_MS, FailureLimiter, MAX_FAILURES_PER_EMAIL, MAX_FAILURES_PER_IP } from "./rate-limit.js";
import { hashToken } from "./tokens.js";

export interface RouteOptions {
  now: Clock;
  baseUrl: string;
}

const inviteForm = `<!doctype html><title>Garmr</title>
<h1>Set your password</h1>
<form method="post"><input type="password" name="password" minlength="${MIN_PASSWORD_LENGTH}" required autofocus>
<button>Set password</button></form>`;

const signinForm = `<!doctype html><title>Garmr</title>
<h1>Sign in</h1>
<form method="post"><input type="email" name="email" required autofocus>
<input type="password" name="password" required><button>Sign in</button></form>`;

export function registerRoutes(server: FastifyInstance, db: DatabaseSync, { now }: RouteOptions) {
  server.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  const signinByEmail = new FailureLimiter(MAX_FAILURES_PER_EMAIL, FAIL_WINDOW_MS, now);
  const signinByIp = new FailureLimiter(MAX_FAILURES_PER_IP, FAIL_WINDOW_MS, now);
  const tooMany = (reply: FastifyReply, ms: number) =>
    reply.code(429).header("retry-after", Math.ceil(ms / 1000)).send("Too many attempts, try again later");

  const inviteByIp = new FailureLimiter(MAX_FAILURES_PER_IP, FAIL_WINDOW_MS, now);
  /** Counts a bad or expired Invite token against the caller's IP, then answers 404. */
  const notFound = (req: FastifyRequest, reply: FastifyReply) => {
    inviteByIp.recordFailure(req.ip);
    return reply.code(404).type("text/html").send("Invite not found");
  };
  const openInvite = (token: string) =>
    db
      .prepare("SELECT user_id FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
      .get(hashToken(token), now());

  server.addHook("onRequest", async (req, reply) => {
    const blocked = req.url.startsWith("/invite/") ? inviteByIp.blockedFor(req.ip) : 0;
    if (blocked) return tooMany(reply, blocked);
  });

  server.get<{ Params: { token: string } }>("/invite/:token", async (req, reply) => {
    if (!openInvite(req.params.token)) return notFound(req, reply);
    return reply.type("text/html").send(inviteForm);
  });

  server.post<{ Params: { token: string }; Body: { password?: string } }>(
    "/invite/:token",
    async (req, reply) => {
      // Check the token first so an unauthenticated caller can't force argon2 work with a fake one.
      if (!openInvite(req.params.token)) return notFound(req, reply);
      const password = req.body?.password ?? "";
      if (password.length < MIN_PASSWORD_LENGTH) {
        return reply.code(400).send(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
      }
      const hash = await hashPassword(password);
      const tokenHash = hashToken(req.params.token);
      // Consuming the Invite and setting the password succeed or fail together.
      const redeemed = transaction(db, () => {
        const consumed = db
          .prepare(
            "UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id",
          )
          .get(now(), tokenHash, now());
        if (!consumed) return false;
        const userId = consumed.user_id as number;
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, userId);
        endSessionsFor(db, userId);
        return true;
      });
      if (!redeemed) return notFound(req, reply);
      return reply.type("text/html").send("Password set. You can now sign in.");
    },
  );

  server.get("/signin", async (_req, reply) => reply.type("text/html").send(signinForm));

  server.post<{ Body: { email?: string; password?: string } }>("/signin", async (req, reply) => {
    const { email = "", password = "" } = req.body ?? {};
    const emailKey = email.trim().toLowerCase();
    const blocked = Math.max(signinByEmail.blockedFor(emailKey), signinByIp.blockedFor(req.ip));
    if (blocked) return tooMany(reply, blocked);
    const user = db
      .prepare("SELECT id, password_hash FROM users WHERE email = ?")
      .get(email) as { id: number; password_hash: string | null } | undefined;
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
    if (!user?.password_hash || !ok) {
      signinByEmail.recordFailure(emailKey);
      signinByIp.recordFailure(req.ip);
      return reply.code(401).send("Invalid email or password");
    }
    signinByEmail.reset(emailKey);
    startSession(db, reply, user.id, now);
    return { ok: true };
  });

  server.post("/signout", async (req, reply) => {
    endSession(db, req, reply);
    return { ok: true };
  });

  server.get("/me", async (req, reply) => {
    const user = currentUser(db, req, now);
    if (!user) return reply.code(401).send({ error: "not signed in" });
    return user;
  });
}
