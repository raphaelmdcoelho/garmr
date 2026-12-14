import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { dummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "./password.js";
import { hashToken, newToken } from "./tokens.js";

const SESSION_COOKIE = "garmr_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

const inviteForm = `<!doctype html><title>Garmr</title>
<h1>Set your password</h1>
<form method="post"><input type="password" name="password" minlength="${MIN_PASSWORD_LENGTH}" required autofocus>
<button>Set password</button></form>`;

const signinForm = `<!doctype html><title>Garmr</title>
<h1>Sign in</h1>
<form method="post"><input type="email" name="email" required autofocus>
<input type="password" name="password" required><button>Sign in</button></form>`;

function readCookie(req: FastifyRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
}

export function registerRoutes(server: FastifyInstance, db: DatabaseSync) {
  server.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  const notFound = (reply: FastifyReply) => reply.code(404).type("text/html").send("Invite not found");
  const openInvite = (token: string) =>
    db
      .prepare("SELECT user_id FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
      .get(hashToken(token), Date.now());

  server.get<{ Params: { token: string } }>("/invite/:token", async (req, reply) => {
    if (!openInvite(req.params.token)) return notFound(reply);
    return reply.type("text/html").send(inviteForm);
  });

  server.post<{ Params: { token: string }; Body: { password?: string } }>(
    "/invite/:token",
    async (req, reply) => {
      const password = req.body?.password ?? "";
      if (password.length < MIN_PASSWORD_LENGTH) {
        return reply.code(400).send(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
      }
      const hash = await hashPassword(password);
      const tokenHash = hashToken(req.params.token);
      db.exec("BEGIN");
      try {
        // Consuming the Invite and setting the password succeed or fail together.
        const consumed = db
          .prepare(
            "UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id",
          )
          .get(Date.now(), tokenHash, Date.now());
        if (!consumed) {
          db.exec("ROLLBACK");
          return notFound(reply);
        }
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, consumed.user_id as number);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return reply.type("text/html").send("Password set. You can now sign in.");
    },
  );

  server.get("/signin", async (_req, reply) => reply.type("text/html").send(signinForm));

  server.post<{ Body: { email?: string; password?: string } }>("/signin", async (req, reply) => {
    const { email = "", password = "" } = req.body ?? {};
    const user = db
      .prepare("SELECT id, password_hash FROM users WHERE email = ?")
      .get(email) as { id: number; password_hash: string | null } | undefined;
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
    if (!user?.password_hash || !ok) return reply.code(401).send("Invalid email or password");

    const token = newToken();
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(token),
      user.id,
      Date.now() + SESSION_TTL_MS,
    );
    reply.header(
      "set-cookie",
      `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
    );
    return { ok: true };
  });

  server.post("/signout", async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    reply.header("set-cookie", `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
    return { ok: true };
  });

  server.get("/me", async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    const user = token
      ? (db
          .prepare(
            `SELECT u.email, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = ? AND s.expires_at > ?`,
          )
          .get(hashToken(token), Date.now()) as { email: string; is_admin: number } | undefined)
      : undefined;
    if (!user) return reply.code(401).send({ error: "not signed in" });
    return { email: user.email, isAdmin: user.is_admin === 1 };
  });
}
