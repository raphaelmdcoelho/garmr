import { afterEach, expect, test } from "vitest";
import { openDatabase } from "../src/db.js";
import { PASSWORD, closeApps, cookieOf, form, registerClient, setAccess, setup, signedInUser } from "./helpers.js";

afterEach(closeApps);

/** Alice (User 2, signed in) and two Client Apps: Notes (1) and Wiki (2). */
async function world() {
  const ctx = await setup();
  await registerClient(ctx.url, ctx.adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/callback" });
  await registerClient(ctx.url, ctx.adminCookie, { name: "Wiki", redirect_uris: "https://wiki.example.com/oidc/cb\nhttps://wiki.example.com/other" });
  const aliceCookie = await signedInUser(ctx.url, ctx.adminCookie, "alice@example.com");
  const launcher = async () => await (await fetch(`${ctx.url}/`, { headers: { cookie: aliceCookie } })).text();
  return { ...ctx, aliceCookie, launcher };
}

test("the Launcher lists exactly the Client Apps the User has Access to, as links", async () => {
  const { url, adminCookie, launcher } = await world();

  await setAccess(url, adminCookie, 2, [1]);
  let page = await launcher();
  expect(page).toContain('<a href="https://notes.example.com/">Notes</a>');
  expect(page).not.toContain("Wiki");

  await setAccess(url, adminCookie, 2, [2]);
  page = await launcher();
  expect(page).toContain('<a href="https://wiki.example.com/">Wiki</a>');
  expect(page).not.toContain("Notes");
});

test("a User with no Access sees an empty state, not a blank list", async () => {
  const { launcher } = await world();

  const page = await launcher();

  expect(page).toContain("You don't have access to any apps yet");
  expect(page).not.toContain("<li>");
});

test("a visitor who is not signed in is sent to sign in, and comes back to the Launcher", async () => {
  const { url } = await world();

  const anonymous = await fetch(`${url}/`, { redirect: "manual" });
  expect(anonymous.status).toBe(303);
  const signinUrl = anonymous.headers.get("location")!;
  expect(signinUrl).toBe("/signin?return_to=%2F");

  const page = await (await fetch(url + signinUrl)).text();
  expect(page).toContain('name="return_to" value="/"');

  const signin = await fetch(`${url}/signin`, { ...form({ email: "alice@example.com", password: PASSWORD, return_to: "/" }), redirect: "manual" });
  expect(signin.status).toBe(303);
  expect(signin.headers.get("location")).toBe("/");
  const launcher = await fetch(`${url}/`, { headers: { cookie: cookieOf(signin) } });
  expect(await launcher.text()).toContain("Your apps");
});

test("signing in with a return_to that is not one of ours does not redirect", async () => {
  const { url } = await world();
  for (const return_to of ["https://evil.example.net/", "//evil.example.net", "/\\evil.example.net", "/admin/users"]) {
    const res = await fetch(`${url}/signin`, { ...form({ email: "alice@example.com", password: PASSWORD, return_to }), redirect: "manual" });
    expect([return_to, res.status]).toEqual([return_to, 200]);
  }
});

test("an app that predates encrypted secrets is flagged for the Admin and kept out of the Launcher", async () => {
  const { url, adminCookie, dbPath, launcher } = await world();
  await setAccess(url, adminCookie, 2, [1, 2]);
  openDatabase(dbPath).db.prepare("UPDATE client_apps SET secret_enc = NULL WHERE id = 1").run(); // as left by migration 0006

  const page = await launcher();
  expect(page).not.toContain("Notes");
  expect(page).toContain('<a href="https://wiki.example.com/">Wiki</a>');

  const admin = await (await fetch(`${url}/admin/clients`, { headers: { cookie: adminCookie } })).text();
  expect(admin).toMatch(/Notes[\s\S]*register it again/);
  expect(admin).not.toMatch(/Wiki[^<]*<code>[^<]*<\/code>\s*[^<]*register it again/);
});

test("only an Admin sees the admin links on the Launcher", async () => {
  const { url, adminCookie, launcher } = await world();

  const asAdmin = await (await fetch(`${url}/`, { headers: { cookie: adminCookie } })).text();

  expect(asAdmin).toContain('href="/admin/access"');
  expect(await launcher()).not.toContain("/admin/");
});
