import { createHash, randomBytes } from "node:crypto";
import { expect } from "vitest";
import { Browser, PASSWORD, form, registerClient, setAccess, setup, signedInUser } from "./helpers.js";

export const REDIRECT_URI = "https://notes.example.com/callback";
export const b64url = (b: Buffer) => b.toString("base64url");
export const claimsOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());

/** Registers an app, creates alice (with a password), and optionally grants her Access to it. */
export async function world({ grant }: { grant: boolean }) {
  const ctx = await setup();
  const { clientId, secret } = await registerClient(ctx.url, ctx.adminCookie, { name: "Notes", redirect_uris: REDIRECT_URI });
  const aliceCookie = await signedInUser(ctx.url, ctx.adminCookie, "alice@example.com"); // User 2, password PASSWORD
  if (grant) await setAccess(ctx.url, ctx.adminCookie, 2, [1]);
  return { ...ctx, aliceCookie, clientId, secret };
}

/** Plays the Client App and the browser up to the redirect back: authorization request, sign-in if asked, redirect URI. */
export async function authorize(w: { url: string; clientId: string }, browser: Browser, overrides: Record<string, string | undefined> = {}, { signIn = true } = {}) {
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
  const html = step.left ? "" : await step.res.text();
  const returnTo = /name="return_to" value="([^"]+)"/.exec(html)?.[1];
  if (returnTo && signIn) {
    const signin = await browser.request("/signin", form({ email: "alice@example.com", password: PASSWORD, return_to: returnTo }));
    step = await browser.follow(signin.headers.get("location")!);
  }
  return { ...step, html, callback: step.left ? new URL(step.left) : undefined, verifier };
}

/** The Client App's side of the code exchange: returns the token endpoint's response body. */
export async function exchangeCode(w: { url: string; clientId: string; secret: string }, browser: Browser, callback: URL, verifier: string) {
  const basic = Buffer.from(`${encodeURIComponent(w.clientId)}:${encodeURIComponent(w.secret)}`).toString("base64");
  const res = await browser.request("/oidc/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: REDIRECT_URI, code_verifier: verifier }).toString(),
  });
  return res.json();
}

