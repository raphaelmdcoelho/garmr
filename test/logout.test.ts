import { afterEach, expect, test } from "vitest";
import { Browser, PASSWORD, closeApps, form, setAccess, signedInUser } from "./helpers.js";
import { authorize, claimsOf, exchangeCode, world } from "./oidc-helpers.js";

afterEach(closeApps);

test("after signing out, the next authorization asks for sign-in again", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  expect((await authorize(w, browser)).callback?.searchParams.has("code")).toBe(true);

  // Still signed in: the Client App gets a code without any prompt.
  expect((await authorize(w, browser, {}, { signIn: false })).callback?.searchParams.has("code")).toBe(true);

  await browser.request("/signout", { method: "POST" });

  const after = await authorize(w, browser, {}, { signIn: false });
  expect(after.callback).toBeUndefined();
  expect(after.html).toContain('name="return_to"');

  // Signing in again works as before.
  expect((await authorize(w, browser)).callback?.searchParams.has("code")).toBe(true);
});

test("an expired Garmr session no longer counts, and signing out ends the Launcher too", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  expect((await authorize(w, browser)).callback?.searchParams.has("code")).toBe(true);
  expect((await browser.request("/")).status).toBe(200);

  w.clock.now += 8 * 60 * 60 * 1000 + 1; // Garmr sessions last 8 hours; the provider's own session is still alive

  expect((await authorize(w, browser, {}, { signIn: false })).callback).toBeUndefined();
  expect((await browser.request("/")).status).toBe(303);
});

test("a different User signing in gets their own identity, not the one the provider remembers", async () => {
  const w = await world({ grant: true });
  const browser = new Browser(w.url);
  expect((await authorize(w, browser)).callback?.searchParams.has("code")).toBe(true); // Alice

  await signedInUser(w.url, w.adminCookie, "bob@example.com"); // User 3
  await setAccess(w.url, w.adminCookie, 3, [1]);
  await browser.request("/signin", form({ email: "bob@example.com", password: PASSWORD })); // Bob replaces Alice at Garmr

  const { callback, verifier } = await authorize(w, browser, {}, { signIn: false });
  const tokens = await exchangeCode(w, browser, callback!, verifier);

  expect(claimsOf(tokens.id_token)).toMatchObject({ sub: "3", email: "bob@example.com" });
});

test("the Launcher has a Sign out button that ends the session and returns to sign-in", async () => {
  const w = await world({ grant: true });
  const launcher = await (await fetch(`${w.url}/`, { headers: { cookie: w.aliceCookie } })).text();
  expect(launcher).toMatch(/<form method="post" action="\/signout"><button[^>]*>Sign out<\/button><\/form>/);

  const out = await fetch(`${w.url}/signout`, { method: "POST", headers: { cookie: w.aliceCookie }, redirect: "manual" });

  expect(out.status).toBe(303);
  expect(out.headers.get("location")).toBe("/signin");
  expect((await fetch(`${w.url}/me`, { headers: { cookie: w.aliceCookie } })).status).toBe(401);
});

test("Garmr advertises no OIDC logout (its notices to apps are its own, see logout-notify.ts)", async () => {
  const w = await world({ grant: true });

  const doc = await (await fetch(`${w.url}/oidc/.well-known/openid-configuration`, {
    headers: { "x-forwarded-proto": "https", "x-forwarded-host": "auth.example.com" },
  })).json();

  expect(doc.backchannel_logout_supported).not.toBe(true);
  expect(doc.frontchannel_logout_supported).not.toBe(true);
  expect(Object.keys(doc).filter((k) => /logout/.test(k) && doc[k] === true)).toEqual([]);
});
