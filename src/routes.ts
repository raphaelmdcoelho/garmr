import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.js";
import { transaction } from "./db.js";
import { dummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "./password.js";
import { currentUser, endSession, endSessionsFor, startSession } from "./session.js";
import { FAIL_WINDOW_MS, FailureLimiter, MAX_FAILURES_PER_EMAIL, MAX_FAILURES_PER_IP } from "./rate-limit.js";
import { page } from "./html.js";
import { notifyLogout } from "./logout-notify.js";
import { hashToken } from "./tokens.js";

export interface RouteOptions {
  now: Clock;
  baseUrl: string;
  /** Server key for secrets kept at rest (Client App secrets). */
  secretKey: Buffer;
}

const inviteForm = page("Garmr", `<h1>Set your password</h1>
<form method="post" class="gr-stack"><div class="gr-field"><label class="gr-field__label" for="password">Password</label>
<p class="gr-field__hint" id="password-hint">At least ${MIN_PASSWORD_LENGTH} characters.</p>
<input class="gr-text-field" id="password" type="password" name="password" minlength="${MIN_PASSWORD_LENGTH}" required autofocus aria-describedby="password-hint"></div>
<div><button class="gr-button">Set password</button></div></form>`);

const escapeAttr = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Only the Launcher and the OIDC interaction may follow a sign-in; anything else (another site, another page) is ignored. */
export const safeReturnTo = (value: unknown) => (typeof value === "string" && /^(\/|\/interaction\/[\w-]+)$/.test(value) ? value : undefined);

const signinForm = (returnTo?: string) => page("Garmr", `<h1>Sign in</h1>
<form method="post" class="gr-stack"><div class="gr-field"><label class="gr-field__label" for="email">Email</label>
<input class="gr-text-field" id="email" type="email" name="email" required autofocus></div>
<div class="gr-field"><label class="gr-field__label" for="password">Password</label>
<input class="gr-text-field" id="password" type="password" name="password" required></div>${returnTo ? `<input type="hidden" name="return_to" value="${escapeAttr(returnTo)}">` : ""}<div><button class="gr-button">Sign in</button></div></form>
<p><a href="/forgot-password">Forgot password?</a></p>
<div class="gr-cluster"><button class="gr-button" data-variant="secondary" id="passkey" type="button">Sign in with a passkey</button> <span id="msg" role="status"></span></div>
<script src="/assets/webauthn.js"></script>
<script>
document.getElementById("passkey").onclick = async () => {
  const msg = document.getElementById("msg");
  try {
    const optionsJSON = await (await fetch("/signin/passkey/options", { method: "POST" })).json();
    const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON });
    const returnTo = document.querySelector("[name=return_to]");
    const res = await fetch("/signin/passkey", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response, return_to: returnTo ? returnTo.value : undefined }),
    });
    if (res.ok) location.href = (await res.json()).redirect || "/";
    else msg.textContent = res.status === 429 ? "Too many attempts, try again later." : "Passkey sign-in failed.";
  } catch (err) {
    msg.textContent = "Passkey sign-in was cancelled or is not supported here.";
  }
};
</script>`);

export const tooMany = (reply: FastifyReply, ms: number) =>
  reply.code(429).header("retry-after", Math.ceil(ms / 1000)).send("Too many attempts, try again later");

export function registerRoutes(server: FastifyInstance, db: DatabaseSync, { now, secretKey }: RouteOptions) {
  server.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  // shortcut: the email limit lets anyone lock a real User out for 15 minutes by failing sign-ins for their address;
  // acceptable for a handful of Users, revisit (e.g. per email+IP) if Garmr gains many.
  const signinByEmail = new FailureLimiter(MAX_FAILURES_PER_EMAIL, FAIL_WINDOW_MS, now);
  const signinByIp = new FailureLimiter(MAX_FAILURES_PER_IP, FAIL_WINDOW_MS, now);

  const inviteByIp = new FailureLimiter(MAX_FAILURES_PER_IP, FAIL_WINDOW_MS, now);
  /** A bad or expired Invite token counts against the caller's IP; past the limit the answer is 429. Valid tokens are never throttled. */
  const notFound = (req: FastifyRequest, reply: FastifyReply) => {
    const blocked = inviteByIp.blockedFor(req.ip);
    if (blocked) return tooMany(reply, blocked);
    inviteByIp.record(req.ip);
    return reply.code(404).type("text/html").send("Invite not found");
  };
  const openInvite = (token: string) =>
    db
      .prepare("SELECT user_id FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
      .get(hashToken(token), now());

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
        if (!consumed) return undefined;
        const userId = consumed.user_id as number;
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, userId);
        endSessionsFor(db, userId);
        db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(userId); // a reset replaces every credential, not just the password
        return userId;
      });
      if (!redeemed) return notFound(req, reply);
      await notifyLogout(db, secretKey, redeemed); // a reset ends the User's sessions in the apps as well
      // Holding the Invite and choosing the password is proof enough: sign in and go to the Launcher.
      startSession(db, reply, redeemed, now);
      return reply.redirect("/", 303);
    },
  );

  // No email delivery exists, so recovery is an Admin issuing a new Invite link (an Admin who is locked out uses the CLI's reset-password).
  server.get("/forgot-password", async (_req, reply) =>
    reply.type("text/html").send(page("Garmr", `<h1>Forgot your password?</h1><p>Ask a Garmr admin to re-issue your invite. They will send you a single-use link to set a new password.</p><p><a href="/signin">Back to sign in</a></p>`)),
  );

  server.get<{ Querystring: { return_to?: string } }>("/signin", async (req, reply) =>
    reply.type("text/html").send(signinForm(safeReturnTo(req.query.return_to) ?? "/")),
  );

  server.post<{ Body: { email?: string; password?: string; return_to?: string } }>("/signin", async (req, reply) => {
    const { email = "", password = "" } = req.body ?? {};
    const emailKey = email.trim().toLowerCase().slice(0, 254);
    const blocked = Math.max(signinByEmail.blockedFor(emailKey), signinByIp.blockedFor(req.ip));
    if (blocked) return tooMany(reply, blocked);
    // Count the attempt now, before argon2's await, so a burst of parallel requests can't all pass the check.
    signinByEmail.record(emailKey);
    signinByIp.record(req.ip);
    const user = db
      .prepare("SELECT id, password_hash FROM users WHERE email = ?")
      .get(email) as { id: number; password_hash: string | null } | undefined;
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
    if (!user?.password_hash || !ok) return reply.code(401).send("Invalid email or password");
    signinByEmail.reset(emailKey);
    signinByIp.release(req.ip);
    startSession(db, reply, user.id, now);
    const returnTo = safeReturnTo(req.body?.return_to);
    return returnTo ? reply.redirect(returnTo, 303) : { ok: true };
  });

  server.post("/signout", async (req, reply) => {
    const user = currentUser(db, req, now);
    endSession(db, req, reply);
    if (user) await notifyLogout(db, secretKey, user.id); // Client Apps end their own sessions too
    return reply.redirect("/signin", 303);
  });

  // A Client App sends its own User here after ending its own session: Garmr's session ends too, so the app needs a real
  // sign-in next time, but the other apps are not told and keep theirs. (POST /signout above is "sign out everywhere".)
  // shortcut: a GET, so any page can log a User out of Garmr (a nuisance, not a breach); make it a POST with a form if that matters.
  server.get("/logout", async (req, reply) => {
    endSession(db, req, reply);
    return reply.redirect("/signin", 303);
  });

  server.get("/me", async (req, reply) => {
    const user = currentUser(db, req, now);
    if (!user) return reply.code(401).send({ error: "not signed in" });
    return user;
  });
}
