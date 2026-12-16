# 07: OIDC sign-in for a Client App

**What to build:** node-oidc-provider is mounted with discovery, authorization code with PKCE, and short-lived tokens (~15 min) carrying only id, email and name. A User with Access gets in; one without is refused.

**Blocked by:** 05, 06

**Status:** done

- [x] Discovery document is served
- [x] Code flow with PKCE works end to end against a sample Client App (automated test)
- [x] User without Access is refused at authorization
- [x] Tokens contain only id, email and name

## Notes

- Mounted at `/oidc` with `@fastify/middie` (`src/oidc.ts`); issuer is `GARMR_BASE_URL` + `/oidc`. Code flow only, PKCE required (S256 is the library's only method), no refresh tokens, no implicit/hybrid. Access and ID tokens last 15 minutes; the authorization code keeps the library's 1 minute.
- Claims: `sub` (the User id), `email`, `name`, by scope (`openid`, `email`, `profile`), and also in the ID Token (`conformIdTokenClaims: false`). `name` is `users.name` (new nullable column, no screen to set it yet) or the email.
- Browser flow: `/oidc/auth` -> `/interaction/:uid` (Garmr route) -> if not signed in, `/signin?return_to=/interaction/:uid` (only `/interaction/<id>` paths are accepted as `return_to`; `POST /signin` then answers 303 instead of JSON) -> login or `access_denied` -> consent is granted automatically.
- Access is enforced three ways, all live: a login-prompt check re-runs `hasAccessToClient` on every authorization (so a live provider session cannot bypass a revocation), the interaction refuses with `access_denied`, and `findAccount` refuses any token for a revoked User (code exchange, userinfo). `findAccount` must not return undefined during session load: the library then crashes (500) in its consent check.
- Client secrets are encrypted at rest with the server key `GARMR_SECRET_KEY` (required to start; 32 bytes base64; `docker-compose.yml` refuses to start without it). The ID Token signing key is generated per install, sealed with the same key and kept in `oidc_keys`. Without that, the library falls back to a public development key that anyone could use to forge tokens.
- Provider state (sessions, grants, codes, access tokens, interactions) lives in `oidc_state` (migration 0009), payload sealed with `GARMR_SECRET_KEY` and row ids hashed (a code or token is its own id), so a restart signs nobody out and an in-flight login can be finished. Expired rows are ignored on read and deleted on every write. `revokeByGrantId` touches only models issued under a grant, since an Interaction can carry the same grant id and must survive. `Client` records still come from `client_apps`.
- `shortcut:` `provider.proxy = true` trusts `X-Forwarded-*` from anyone; fine only behind Caddy.
- For ticket 10 (logout): the provider keeps its own session (14 days) next to Garmr's (8 hours). Signing out of Garmr does not end the provider session, and a Client App can still get codes silently while it lasts. Resolved in ticket 10 (Garmr's session now decides).
- Not tested: signature verification of the ID Token (tests decode it), a real third-party OIDC client library, the Docker/Caddy path.
- Review fixes: a stale or unknown `/interaction/<uid>` answers 400 with "This sign-in link has expired", not a 500 (and a failure after the response is handed to the library closes the connection); `findAccount` refuses any token that carries no client id; Client Apps with no usable secret (registered before migration 0006) are flagged "register it again" in `/admin/clients` and left out of the Launcher.
