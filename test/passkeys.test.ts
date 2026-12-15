import { afterEach, expect, test } from "vitest";
import { PASSWORD, closeApps, cookieOf, form, inviteLinkIn, setup, signedInUser } from "./helpers.js";
import { VirtualAuthenticator } from "./virtual-authenticator.js";

afterEach(closeApps);

const json = (cookie?: string, body?: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body ?? {}),
});

/** Registers a Passkey for a signed-in User through the real endpoints. */
async function registerPasskey(url: string, cookie: string, device: VirtualAuthenticator, label = "Laptop") {
  const options = await (await fetch(`${url}/account/passkeys/options`, json(cookie))).json();
  return fetch(`${url}/account/passkeys`, json(cookie, { response: device.create(options), label }));
}

test("a signed-in User registers a Passkey and sees it listed", async () => {
  const { url, adminCookie } = await setup();
  const aliceCookie = await signedInUser(url, adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();

  const options = await (await fetch(`${url}/account/passkeys/options`, json(aliceCookie))).json();
  expect(options.rp.id).toBe("auth.example.com");
  expect(options.user.name).toBe("alice@example.com");
  expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });

  const res = await fetch(`${url}/account/passkeys`, json(aliceCookie, { response: device.create(options), label: "Laptop" }));
  expect(res.status).toBe(200);

  const page = await (await fetch(`${url}/account/passkeys`, { headers: { cookie: aliceCookie } })).text();
  expect(page).toContain("<li>Laptop");
});

test("registration is refused without a sign-in, from another origin, and for a stale, reused or foreign challenge", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const bobCookie = await signedInUser(w.url, w.adminCookie, "bob@example.com");
  const optionsFor = async (cookie: string) => (await fetch(`${w.url}/account/passkeys/options`, json(cookie))).json();
  const submit = (cookie: string | undefined, response: unknown) => fetch(`${w.url}/account/passkeys`, json(cookie, { response }));

  expect((await fetch(`${w.url}/account/passkeys/options`, json())).status).toBe(401);
  expect((await submit(undefined, {})).status).toBe(401);

  const evil = await fetch(`${w.url}/account/passkeys/options`, { ...json(aliceCookie), headers: { ...json(aliceCookie).headers, origin: "https://evil.example.net" } });
  expect(evil.status).toBe(403);

  // A response made for another origin, or without user verification, does not verify.
  const wrongOrigin = await optionsFor(aliceCookie);
  expect((await submit(aliceCookie, new VirtualAuthenticator("https://evil.example.net").create(wrongOrigin))).status).toBe(400);
  const noUv = await optionsFor(aliceCookie);
  expect((await submit(aliceCookie, new VirtualAuthenticator().create(noUv, { userVerified: false }))).status).toBe(400);

  // A challenge issued to Alice cannot be used by Bob.
  const forAlice = await optionsFor(aliceCookie);
  expect((await submit(bobCookie, new VirtualAuthenticator().create(forAlice))).status).toBe(400);

  // A challenge works once.
  const once = await optionsFor(aliceCookie);
  const device = new VirtualAuthenticator();
  const response = device.create(once);
  expect((await submit(aliceCookie, response)).status).toBe(200);
  expect((await submit(aliceCookie, response)).status).toBe(400);

  // A challenge expires after 5 minutes.
  const stale = await optionsFor(aliceCookie);
  w.clock.now += 5 * 60 * 1000 + 1;
  expect((await submit(aliceCookie, new VirtualAuthenticator().create(stale))).status).toBe(400);
});

test("registering the same credential twice is refused cleanly", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();

  expect((await registerPasskey(w.url, aliceCookie, device)).status).toBe(200);
  expect((await registerPasskey(w.url, aliceCookie, device, "Again")).status).toBe(400);

  const page = await (await fetch(`${w.url}/account/passkeys`, { headers: { cookie: aliceCookie } })).text();
  expect(page).not.toContain("<li>Again");
});

/** The sign-in half: options with no email asked for, then the signed response. */
async function signInWithPasskey(url: string, device: VirtualAuthenticator, extra: Record<string, unknown> = {}, tweak: Parameters<VirtualAuthenticator["get"]>[1] = {}) {
  const options = await (await fetch(`${url}/signin/passkey/options`, json())).json();
  return fetch(`${url}/signin/passkey`, json(undefined, { response: device.get(options, tweak), ...extra }));
}

test("a User signs in with a Passkey instead of a password", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, device);

  const options = await (await fetch(`${w.url}/signin/passkey/options`, json())).json();
  expect(options.rpId).toBe("auth.example.com");
  expect(options.userVerification).toBe("required");
  expect(options.allowCredentials ?? []).toEqual([]); // discoverable: the User is not asked for an email first

  const res = await fetch(`${w.url}/signin/passkey`, json(undefined, { response: device.get(options), return_to: "/" }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, redirect: "/" });
  const cookie = cookieOf(res);
  expect(await (await fetch(`${w.url}/me`, { headers: { cookie } })).json()).toMatchObject({ email: "alice@example.com", isAdmin: false });

  // Using it again moves the counter forward; a response that goes backwards is refused (a cloned authenticator).
  expect((await signInWithPasskey(w.url, device)).status).toBe(200);
  expect((await signInWithPasskey(w.url, device, {}, { counter: 1 })).status).toBe(401);
});

test("Passkey sign-in refuses replays, strangers, forged signatures, other origins, stale challenges and garbage", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, device);
  const optionsNow = async () => (await fetch(`${w.url}/signin/passkey/options`, json())).json();
  const attempt = async (response: unknown) => {
    const res = await fetch(`${w.url}/signin/passkey`, json(undefined, { response }));
    return { status: res.status, cookie: cookieOf(res) };
  };

  // A response works once; sending the same one again is a replay.
  const options = await optionsNow();
  const response = device.get(options);
  expect((await attempt(response)).status).toBe(200);
  expect(await attempt(response)).toEqual({ status: 401, cookie: "" });

  // A device Garmr has never seen.
  expect(await attempt(new VirtualAuthenticator().get(await optionsNow()))).toEqual({ status: 401, cookie: "" });

  // A known credential id, signed with some other key.
  expect(await attempt(device.get(await optionsNow(), { signWith: VirtualAuthenticator.strangerKey() }))).toEqual({ status: 401, cookie: "" });

  // Made for another origin.
  expect(await attempt(device.get(await optionsNow(), { origin: "https://evil.example.net" }))).toEqual({ status: 401, cookie: "" });

  // No user verification (the device did not check a PIN or biometric).
  expect(await attempt(device.get(await optionsNow(), { userVerified: false }))).toEqual({ status: 401, cookie: "" });

  // The user handle names a different User than the credential belongs to.
  const wrongHandle = device.get(await optionsNow());
  wrongHandle.response.userHandle = Buffer.from("1").toString("base64url");
  expect(await attempt(wrongHandle)).toEqual({ status: 401, cookie: "" });

  // A challenge nobody issued, a registration challenge, and garbage.
  const forged = device.get({ challenge: Buffer.from("made up by the client").toString("base64url") });
  expect(await attempt(forged)).toEqual({ status: 401, cookie: "" });
  const registerOptions = await (await fetch(`${w.url}/account/passkeys/options`, json(aliceCookie))).json();
  expect(await attempt(device.get(registerOptions))).toEqual({ status: 401, cookie: "" });
  expect((await attempt(undefined)).status).toBe(401);
  expect((await attempt({ id: 5 })).status).toBe(401);

  // A challenge expires after 5 minutes.
  const stale = device.get(await optionsNow());
  w.clock.now += 5 * 60 * 1000 + 1;
  expect(await attempt(stale)).toEqual({ status: 401, cookie: "" });
});

test("a User removes their own Passkey, nobody else's, and password sign-in is unaffected", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const bobCookie = await signedInUser(w.url, w.adminCookie, "bob@example.com");
  const laptop = new VirtualAuthenticator();
  const phone = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, laptop, "Laptop");
  await registerPasskey(w.url, aliceCookie, phone, "Phone");
  const idOf = (d: VirtualAuthenticator) => d.credentialId.toString("base64url");
  const del = (cookie: string | undefined, id: string) =>
    fetch(`${w.url}/account/passkeys/${id}/delete`, { method: "POST", headers: cookie ? { cookie } : {}, redirect: "manual" });
  const listing = async () => await (await fetch(`${w.url}/account/passkeys`, { headers: { cookie: aliceCookie } })).text();

  // Not signed in, or someone else's: refused, and nothing is removed.
  expect((await del(undefined, idOf(laptop))).status).toBe(401);
  expect((await del(bobCookie, idOf(laptop))).status).toBe(404);
  expect(await listing()).toContain("<li>Laptop");

  expect((await del(aliceCookie, idOf(laptop))).status).toBe(303);
  const page = await listing();
  expect(page).not.toContain("<li>Laptop");
  expect(page).toContain("<li>Phone");

  expect((await signInWithPasskey(w.url, laptop)).status).toBe(401); // removed
  expect((await signInWithPasskey(w.url, phone)).status).toBe(200); // kept
  const password = await fetch(`${w.url}/signin`, form({ email: "alice@example.com", password: PASSWORD }));
  expect(password.status).toBe(200);
});

test("redeeming a re-issued Invite resets credentials: Passkeys go too, not only the password", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com"); // User 2
  const device = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, device);

  const reissued = await fetch(`${w.url}/admin/users/2/invite`, { method: "POST", headers: { cookie: w.adminCookie } });
  const link = inviteLinkIn(await reissued.text());
  expect(link).not.toBe("");

  // Re-issuing alone changes nothing; the lost device still works until the Invite is used.
  expect((await signInWithPasskey(w.url, device)).status).toBe(200);

  await fetch(w.url + link, form({ password: "a brand new password" }));

  expect((await signInWithPasskey(w.url, device)).status).toBe(401);
  const page = await (await fetch(`${w.url}/account/passkeys`, { headers: { cookie: (await signIn(w.url, "alice@example.com", "a brand new password")) } })).text();
  expect(page).not.toContain("<li>Laptop");
});

const signIn = async (url: string, email: string, password: string) => cookieOf(await fetch(`${url}/signin`, form({ email, password })));

test("junk Passkey sign-ins are throttled per IP without locking out password sign-in", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, device);
  const stranger = new VirtualAuthenticator();

  for (let i = 0; i < 20; i++) expect((await signInWithPasskey(w.url, stranger)).status).toBe(401);

  // Over the limit: even the genuine device is turned away for a while...
  const blocked = await signInWithPasskey(w.url, device);
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  // ...but anyone behind the same IP can still sign in with a password.
  expect((await fetch(`${w.url}/signin`, form({ email: "alice@example.com", password: PASSWORD }))).status).toBe(200);

  w.clock.now += 15 * 60 * 1000 + 1;
  expect((await signInWithPasskey(w.url, device)).status).toBe(200);
});

test("failed password sign-ins do not block Passkey sign-in", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, device);

  for (let i = 0; i < 25; i++) await fetch(`${w.url}/signin`, form({ email: `nobody${i}@example.com`, password: "wrong password" }));

  expect((await signInWithPasskey(w.url, device)).status).toBe(200);
});

test("asking for sign-in options is throttled per IP, so nobody can flood the challenge table", async () => {
  const w = await setup();
  const ask = async () => (await fetch(`${w.url}/signin/passkey/options`, json())).status;

  for (let i = 0; i < 60; i++) expect(await ask()).toBe(200);
  expect(await ask()).toBe(429);

  w.clock.now += 15 * 60 * 1000 + 1;
  expect(await ask()).toBe(200);
});

test("a malformed registration is a 400, not a crash", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const options = await (await fetch(`${w.url}/account/passkeys/options`, json(aliceCookie))).json();
  const post = (body: unknown) => fetch(`${w.url}/account/passkeys`, json(aliceCookie, body));

  expect((await post({ label: 5, response: new VirtualAuthenticator().create(options) })).status).toBe(400);
  expect((await post({ label: { a: 1 }, response: {} })).status).toBe(400);
  expect((await post({ label: "x" })).status).toBe(400);
  expect((await post({ label: "x", response: "nope" })).status).toBe(400);
  expect((await fetch(`${w.url}/account/passkeys`, { method: "POST", headers: { "content-type": "application/json", cookie: aliceCookie } })).status).toBe(400);
});

test("a successful Passkey sign-in does not eat into the limit", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");
  const device = new VirtualAuthenticator();
  await registerPasskey(w.url, aliceCookie, device);

  for (let i = 0; i < 30; i++) expect((await signInWithPasskey(w.url, device)).status).toBe(200);
});

test("the pages carry the browser side: script, sign-in button, add form and a link from the Launcher", async () => {
  const w = await setup();
  const aliceCookie = await signedInUser(w.url, w.adminCookie, "alice@example.com");

  const script = await fetch(`${w.url}/assets/webauthn.js`);
  expect(script.status).toBe(200);
  expect(script.headers.get("content-type")).toContain("javascript");
  expect(await script.text()).toContain("startAuthentication");

  const signin = await (await fetch(`${w.url}/signin?return_to=/`)).text();
  expect(signin).toContain('src="/assets/webauthn.js"');
  expect(signin).toContain("Sign in with a passkey");
  expect(signin).toContain("/signin/passkey/options");

  const account = await (await fetch(`${w.url}/account/passkeys`, { headers: { cookie: aliceCookie } })).text();
  expect(account).toContain('src="/assets/webauthn.js"');
  expect(account).toContain("/account/passkeys/options");
  expect(account).toContain("Add a passkey");

  const launcher = await (await fetch(`${w.url}/`, { headers: { cookie: aliceCookie } })).text();
  expect(launcher).toContain('<a href="/account/passkeys">Passkeys</a>');
});
