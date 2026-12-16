import middie from "@fastify/middie";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import Provider, { interactionPolicy } from "oidc-provider";
import { hasAccessToClient } from "./access.js";
import { createAdapter } from "./oidc-adapter.js";
import { loadSigningKeys } from "./oidc-keys.js";
import type { RouteOptions } from "./routes.js";
import { currentUser } from "./session.js";

const TOKEN_TTL_SECONDS = 15 * 60;

/** Mounts node-oidc-provider at /oidc: authorization code flow with PKCE (S256) only, identity claims only. */
export async function registerOidc(server: FastifyInstance, db: DatabaseSync, { baseUrl, now, secretKey }: RouteOptions) {
  const issuer = `${baseUrl.replace(/\/$/, "")}/oidc`;
  // Re-check Access on every authorization, so a revoked User is sent through the interaction (and refused there)
  // even when the provider still holds a session for them.
  const policy = interactionPolicy.base();
  policy.get("login")!.checks.add(
    new interactionPolicy.Check("access_revoked", "Access to this app must be checked", (ctx) => {
      const accountId = ctx.oidc.session?.accountId;
      return accountId !== undefined && !hasAccessToClient(db, Number(accountId), ctx.oidc.client!.clientId);
    }),
  );

  // Garmr's own session decides who is signed in: after sign-out (or for a different User) the provider's remembered
  // login no longer counts, so the next authorization goes through sign-in again.
  policy.get("login")!.checks.add(
    new interactionPolicy.Check("garmr_session", "Sign in to Garmr is required", (ctx) => {
      const user = currentUser(db, ctx.req, now);
      return !user || String(user.id) !== ctx.oidc.session?.accountId;
    }),
  );

  const provider = new Provider(issuer, {
    adapter: createAdapter(db, secretKey),
    jwks: loadSigningKeys(db, secretKey),
    responseTypes: ["code"],
    pkce: { required: () => true }, // S256 is the only method this library supports
    features: { devInteractions: { enabled: false } },
    scopes: ["openid", "email", "profile"],
    claims: { acr: null, auth_time: null, iss: null, sid: null, openid: ["sub"], email: ["email"], profile: ["name"] },
    conformIdTokenClaims: false, // put email and name in the ID Token, not only in userinfo
    issueRefreshToken: async () => false,
    interactions: { policy },
    ttl: { AccessToken: TOKEN_TTL_SECONDS, IdToken: TOKEN_TTL_SECONDS },
    // Called with the token for every code exchange and userinfo call, so a revoked Access stops working at once.
    async findAccount(ctx, sub, token) {
      const user = db.prepare("SELECT id, email, name FROM users WHERE id = ?").get(Number(sub)) as
        | { id: number; email: string; name: string | null }
        | undefined;
      const clientId = token?.clientId ?? ctx.oidc?.client?.clientId;
      if (!user || (token && !(clientId && hasAccessToClient(db, user.id, clientId)))) return undefined; // a token with no client is refused too
      return { accountId: sub, claims: async () => ({ sub, email: user.email, name: user.name ?? user.email }) };
    },
  });
  // shortcut: trusts X-Forwarded-* from anyone, so URLs follow the proxy's host; fine while Garmr is only reachable
  // through Caddy (same assumption as trustProxy in main.ts), revisit before exposing it directly.
  provider.proxy = true;

  // Middleware runs before Fastify parses the body, so the provider reads the raw request itself.
  await server.register(middie);
  server.use("/oidc", provider.callback());

  // Where the provider sends the browser to log in or consent; Garmr's own session decides who is signed in.
  server.get<{ Params: { uid: string } }>("/interaction/:uid", async (req, reply) => {
    let details;
    try {
      details = await provider.interactionDetails(req.raw, reply.raw);
    } catch {
      // Unknown or expired (for example after a restart): there is nothing to resume.
      return reply.code(400).type("text/html").send("This sign-in link has expired or is not valid. Start again from the app.");
    }
    const user = currentUser(db, req, now);
    if (!user) return reply.redirect(`/signin?return_to=${encodeURIComponent(`/interaction/${req.params.uid}`)}`, 303);

    const clientId = String(details.params.client_id);
    let result;
    if (details.prompt.name === "login") {
      result = hasAccessToClient(db, user.id, clientId)
        ? { login: { accountId: String(user.id) } }
        : { error: "access_denied", error_description: "You do not have access to this app" };
    } else {
      // Your own apps: consent is implied, so grant whatever the app asked for.
      const grant = details.grantId
        ? (await provider.Grant.find(details.grantId))!
        : new provider.Grant({ accountId: details.session!.accountId, clientId });
      const missing = details.prompt.details.missingOIDCScope as string[] | undefined;
      if (missing) grant.addOIDCScope(missing.join(" "));
      result = { consent: { grantId: await grant.save() } };
    }
    reply.hijack();
    try {
      await provider.interactionFinished(req.raw, reply.raw, result, { mergeWithLastSubmission: false });
    } catch {
      reply.raw.destroy(); // Fastify can no longer answer once the response is hijacked
    }
  });
}
