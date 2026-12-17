import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { escapeHtml, page } from "./html.js";
import { authenticationOptions, listPasskeys, registerPasskey, registrationOptions, relyingParty, removePasskey, verifyPasskeySignIn } from "./passkeys.js";
import { FAIL_WINDOW_MS, FailureLimiter, MAX_FAILURES_PER_IP } from "./rate-limit.js";
import { safeReturnTo, tooMany, type RouteOptions } from "./routes.js";
import { currentUser, startSession } from "./session.js";

// The browser half of SimpleWebAuthn, served by Garmr itself so no third party sees the sign-in page.
// The package does not export the prebuilt bundle, so find it next to the package's main entry (script/index.js).
const webauthnScript = readFileSync(join(dirname(createRequire(import.meta.url).resolve("@simplewebauthn/browser")), "..", "dist", "bundle", "index.umd.min.js"));

/** A User's own Passkeys: list, add and remove. Signed-in Users only, same-origin for writes, never cached. */
export function registerPasskeyRoutes(server: FastifyInstance, db: DatabaseSync, { now, baseUrl }: RouteOptions) {
  const rp = relyingParty(baseUrl);
  // Their own budgets, apart from password sign-in: a Passkey cannot be guessed, so these only bound the work and the
  // rows junk requests cause, and junk here must not lock anyone out of passwords.
  const failuresByIp = new FailureLimiter(MAX_FAILURES_PER_IP, FAIL_WINDOW_MS, now);
  const optionsByIp = new FailureLimiter(60, FAIL_WINDOW_MS, now);

  server.get("/assets/webauthn.js", async (_req, reply) =>
    reply.type("text/javascript").header("cache-control", "public, max-age=3600").send(webauthnScript),
  );

  // Signing in is public: the response itself, checked against the stored public key, is the proof.
  server.post("/signin/passkey/options", async (req, reply) => {
    const blocked = optionsByIp.blockedFor(req.ip);
    if (blocked) return tooMany(reply, blocked);
    optionsByIp.record(req.ip); // every request counts: each one stores a challenge row
    return reply.header("cache-control", "no-store").send(await authenticationOptions(db, rp, now));
  });

  server.post<{ Body: { response?: unknown; return_to?: string } }>("/signin/passkey", async (req, reply) => {
    const blocked = failuresByIp.blockedFor(req.ip);
    if (blocked) return tooMany(reply, blocked);
    failuresByIp.record(req.ip); // counted before the slow work, as for passwords; taken back on success
    const userId = await verifyPasskeySignIn(db, rp, req.body?.response as never, now);
    if (userId === undefined) return reply.code(401).send({ error: "Passkey sign-in failed" });
    failuresByIp.release(req.ip);
    startSession(db, reply, userId, now);
    const redirect = safeReturnTo(req.body?.return_to);
    return reply.header("cache-control", "no-store").send({ ok: true, ...(redirect ? { redirect } : {}) });
  });

  server.register(async (account) => {
    account.addHook("preHandler", async (req, reply) => {
      if (!currentUser(db, req, now)) return reply.code(401).send("Sign in required");
      const origin = req.headers.origin;
      if (req.method === "POST" && origin && origin !== rp.origin) return reply.code(403).send("Cross-origin request refused");
    });
    account.addHook("onSend", async (_req, reply) => void reply.header("cache-control", "no-store"));

    // The preHandler above guarantees a signed-in User on every route here.
    const me = (req: Parameters<typeof currentUser>[1]) => currentUser(db, req, now)!;

    account.get("/account/passkeys", async (req, reply) => {
      const rows = listPasskeys(db, me(req).id)
        .map((p) => `<li>${escapeHtml(p.label)} <form method="post" action="/account/passkeys/${encodeURIComponent(p.id)}/delete" style="display:inline"><button class="gr-button" data-variant="danger">Remove</button></form></li>`)
        .join("");
      return reply.type("text/html").send(page("Garmr", `<h1>Passkeys</h1><ul class="gr-stack">${rows}</ul>
<div class="gr-field"><label class="gr-field__label" for="label">Name</label>
<input class="gr-text-field" id="label" placeholder="e.g. Laptop" maxlength="100"></div>
<div class="gr-cluster"><button class="gr-button" id="add" type="button">Add a passkey</button> <span id="msg" role="status"></span></div>
<p><a href="/">Back</a></p>
<script src="/assets/webauthn.js"></script>
<script>
document.getElementById("add").onclick = async () => {
  const msg = document.getElementById("msg");
  try {
    const optionsJSON = await (await fetch("/account/passkeys/options", { method: "POST" })).json();
    const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON });
    const res = await fetch("/account/passkeys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response, label: document.getElementById("label").value }),
    });
    if (res.ok) location.reload();
    else msg.textContent = "That passkey could not be added.";
  } catch (err) {
    msg.textContent = "Adding a passkey was cancelled or is not supported here.";
  }
};
</script>`));
    });

    account.post<{ Params: { id: string } }>("/account/passkeys/:id/delete", async (req, reply) =>
      removePasskey(db, me(req).id, req.params.id) ? reply.redirect("/account/passkeys", 303) : reply.code(404).send("No such Passkey"),
    );

    account.post("/account/passkeys/options", async (req) => registrationOptions(db, rp, me(req), now));

    account.post<{ Body: { response?: unknown; label?: string } }>("/account/passkeys", async (req, reply) => {
      const { response, label: rawLabel = "" } = req.body ?? {};
      if (typeof rawLabel !== "string" || typeof response !== "object" || response === null) return reply.code(400).send({ error: "Invalid request" });
      const label = rawLabel.trim().slice(0, 100) || "Passkey";
      const ok = await registerPasskey(db, rp, me(req), response as never, label, now);
      return ok ? { ok: true } : reply.code(400).send({ error: "Could not verify the passkey" });
    });
  });
}
