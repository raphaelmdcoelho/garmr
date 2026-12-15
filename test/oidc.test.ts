import { afterEach, expect, test } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/app.js";
import { Browser, PASSWORD, TEST_SECRET_KEY, closeApps, form, registerClient, setAccess, setup, signedInUser } from "./helpers.js";

afterEach(closeApps);

test("discovery advertises only the authorization code flow with S256 PKCE", async () => {
  const { url } = await setup();

  const res = await fetch(`${url}/oidc/.well-known/openid-configuration`, {
    headers: { "x-forwarded-proto": "https", "x-forwarded-host": "auth.example.com" }, // as Caddy sends them
  });
  expect(res.status).toBe(200);
  const doc = await res.json();

  expect(doc.issuer).toBe("https://auth.example.com/oidc");
  expect(doc.authorization_endpoint).toBe("https://auth.example.com/oidc/auth");
  expect(doc.response_types_supported).toEqual(["code"]);
  expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
  expect(doc.jwks_uri).toBe("https://auth.example.com/oidc/jwks");
});

const REDIRECT_URI = "https://notes.example.com/callback";
const b64url = (b: Buffer) => b.toString("base64url");
const claimsOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());

/** Registers an app, creates alice (with a password), and optionally grants her Access to it. */
async function world({ grant }: { grant: boolean }) {
  const ctx = await setup();
  const { clientId, secret } = await registerClient(ctx.url, ctx.adminCookie, { name: "Notes", redirect_uris: REDIRECT_URI });
  await signedInUser(ctx.url, ctx.adminCookie, "alice@example.com"); // User 2, password PASSWORD
  if (grant) await setAccess(ctx.url, ctx.adminCookie, 2, [1]);
  return { ...ctx, clientId, secret };
}

test("the authorization code flow with PKCE works end to end for a User with Access", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authUrl = `/oidc/auth?${new URLSearchParams({
    client_id: w.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    state: "st4te",
    nonce: "n0nce",
    code_challenge: challenge,
    code_challenge_method: "S256",
  })}`;

  // Not signed in yet: Garmr sends the browser to its sign-in page, remembering where to come back to.
  const first = await browser.follow(authUrl);
  expect(first.res.status).toBe(200);
  const returnTo = /name="return_to" value="([^"]+)"/.exec(await first.res.text())?.[1]?.replaceAll("&amp;", "&");
  expect(returnTo).toMatch(/^\/interaction\//);

  // Signing in sends the browser back, and the flow ends at the Client App's redirect URI with a code.
  const signin = await browser.request("/signin", form({ email: "alice@example.com", password: PASSWORD, return_to: returnTo! }));
  expect(signin.status).toBe(303);
  const done = await browser.follow(signin.headers.get("location")!);
  const callback = new URL(done.left!);
  expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
  expect(callback.searchParams.get("state")).toBe("st4te");
  const code = callback.searchParams.get("code")!;

  // The Client App exchanges the code, with its secret and the PKCE verifier.
  const basic = Buffer.from(`${encodeURIComponent(w.clientId)}:${encodeURIComponent(w.secret)}`).toString("base64");
  const token = await browser.request("/oidc/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: verifier }).toString(),
  });
  expect(token.status).toBe(200);
  const tokens = await token.json();
  const identity = claimsOf(tokens.id_token);
  expect(identity).toMatchObject({ sub: "2", email: "alice@example.com", name: "alice@example.com", nonce: "n0nce" });

  const me = await browser.request("/oidc/me", { headers: { authorization: `Bearer ${tokens.access_token}` } });
  expect(await me.json()).toEqual({ sub: "2", email: "alice@example.com", name: "alice@example.com" });
});

/** Plays the Client App and the browser up to the redirect back: authorization request, sign-in if asked, redirect URI. */
async function authorize(w: { url: string; clientId: string }, browser: Browser, overrides: Record<string, string | undefined> = {}) {
  const verifier = b64url(randomBytes(32));
  const params = Object.entries({
    client_id: w.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    state: "st4te",
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    ...overrides,
  }).filter((e): e is [string, string] => e[1] !== undefined);

  let step = await browser.follow(`/oidc/auth?${new URLSearchParams(params)}`);
  const returnTo = step.left ? undefined : /name="return_to" value="([^"]+)"/.exec(await step.res.text())?.[1];
  if (returnTo) {
    const signin = await browser.request("/signin", form({ email: "alice@example.com", password: PASSWORD, return_to: returnTo }));
    step = await browser.follow(signin.headers.get("location")!);
  }
  return { ...step, callback: step.left ? new URL(step.left) : undefined, verifier };
}

test("a User without Access is refused at authorization, and gets no code", async () => {
  const w = await world({ grant: false });

  const { callback } = await authorize(w, new Browser(w.url));

  expect(callback!.origin + callback!.pathname).toBe(REDIRECT_URI);
  expect(callback?.searchParams.get("error")).toBe("access_denied");
  expect(callback?.searchParams.get("state")).toBe("st4te");
  expect(callback?.searchParams.has("code")).toBe(false);
});

test("revoking Access takes effect on the next authorization, even with a live session", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  expect((await authorize(w, browser)).callback?.searchParams.has("code")).toBe(true);

  await setAccess(w.url, w.adminCookie, 2, []);

  const again = (await authorize(w, browser)).callback;
  expect(again?.searchParams.get("error")).toBe("access_denied");
  expect(again?.searchParams.has("code")).toBe(false);
});

test("requests that break the rules are refused: no PKCE, unknown redirect URI, wrong verifier", async () => {
  const w = await world({ grant: true });

  const noPkce = await authorize(w, new Browser(w.url), { code_challenge: undefined, code_challenge_method: undefined });
  expect(noPkce.callback?.searchParams.get("error")).toBe("invalid_request");
  expect(noPkce.callback?.searchParams.has("code")).toBe(false);

  const unknownUri = await authorize(w, new Browser(w.url), { redirect_uri: "https://evil.example.net/cb" });
  expect(unknownUri.callback).toBeUndefined(); // never redirected anywhere
  expect(unknownUri.res.status).toBe(400);

  const browser = new Browser(w.url);
  const ok = await authorize(w, browser);
  const basic = Buffer.from(`${encodeURIComponent(w.clientId)}:${encodeURIComponent(w.secret)}`).toString("base64");
  const exchange = (verifier: string, authorization = `Basic ${basic}`) =>
    browser.request("/oidc/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization },
      body: new URLSearchParams({ grant_type: "authorization_code", code: ok.callback!.searchParams.get("code")!, redirect_uri: REDIRECT_URI, code_verifier: verifier }).toString(),
    });
  const wrongVerifier = await exchange(b64url(randomBytes(32)));
  expect(wrongVerifier.status).toBe(400);
  expect((await wrongVerifier.json()).error).toBe("invalid_grant");
  // The right verifier works, and the code is single-use.
  expect((await exchange(ok.verifier)).status).toBe(200);
  expect((await exchange(ok.verifier)).status).toBe(400);

  const second = await authorize(w, browser);
  const wrongSecret = await browser.request("/oidc/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${w.clientId}:nope`).toString("base64")}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code: second.callback!.searchParams.get("code")!, redirect_uri: REDIRECT_URI, code_verifier: second.verifier }).toString(),
  });
  expect(wrongSecret.status).toBe(401);
});

test("revoking Access before the code is exchanged refuses the exchange", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  const { callback, verifier } = await authorize(w, browser);

  await setAccess(w.url, w.adminCookie, 2, []);

  const basic = Buffer.from(`${encodeURIComponent(w.clientId)}:${encodeURIComponent(w.secret)}`).toString("base64");
  const token = await browser.request("/oidc/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code: callback!.searchParams.get("code")!, redirect_uri: REDIRECT_URI, code_verifier: verifier }).toString(),
  });
  expect(token.status).toBe(400);
  expect((await token.json()).error).toBe("invalid_grant");
});

/** The Client App's side of the code exchange: returns the token endpoint's response body. */
async function exchangeCode(w: { url: string; clientId: string; secret: string }, browser: Browser, callback: URL, verifier: string) {
  const basic = Buffer.from(`${encodeURIComponent(w.clientId)}:${encodeURIComponent(w.secret)}`).toString("base64");
  const res = await browser.request("/oidc/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: REDIRECT_URI, code_verifier: verifier }).toString(),
  });
  return res.json();
}

// Claims the protocol itself puts in an ID Token; everything else is about the User.
const PROTOCOL_CLAIMS = ["iss", "aud", "exp", "iat", "auth_time", "nonce", "sid", "at_hash", "azp", "acr", "amr"];
const userClaims = (jwt: string) => Object.keys(claimsOf(jwt)).filter((k) => !PROTOCOL_CLAIMS.includes(k)).sort();

test("tokens carry only id, email and name, last 15 minutes, and there is no refresh token", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  const { callback, verifier } = await authorize(w, browser);

  const tokens = await exchangeCode(w, browser, callback!, verifier);

  expect(userClaims(tokens.id_token)).toEqual(["email", "name", "sub"]);
  const id = claimsOf(tokens.id_token);
  expect(id.exp - id.iat).toBe(15 * 60);
  expect(tokens.expires_in).toBe(15 * 60);
  expect(tokens.refresh_token).toBeUndefined();

  // An app that asks for less gets less: openid alone discloses only the id.
  const narrow = await authorize(w, new Browser(w.url), { scope: "openid" });
  const narrowTokens = await exchangeCode(w, new Browser(w.url), narrow.callback!, narrow.verifier);
  expect(userClaims(narrowTokens.id_token)).toEqual(["sub"]);
});

const freshDbPath = () => join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
async function jwksOf(dbPath: string) {
  const app = await startApp({ dbPath, port: 0, baseUrl: "https://auth.example.com", secretKey: TEST_SECRET_KEY });
  try {
    return await (await fetch(`${app.url}/oidc/jwks`)).json();
  } finally {
    await app.close();
  }
}

test("each install has its own signing key, kept across restarts, and the JWKS exposes only the public part", async () => {
  const dbPath = freshDbPath();

  const first = await jwksOf(dbPath);
  const restarted = await jwksOf(dbPath);
  const otherInstall = await jwksOf(freshDbPath());

  expect(first.keys).toHaveLength(1);
  expect(restarted).toEqual(first);
  expect(otherInstall).not.toEqual(first); // not a key baked into the library
  expect(first.keys[0]).not.toHaveProperty("d");
});
