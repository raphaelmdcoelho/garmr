import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createAdmin } from "../src/admin.js";
import { TEST_SECRET_KEY, cookieOf, form } from "./helpers.js";

let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setup(email = "admin@example.com") {
  const dbPath = join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
  const { db } = openDatabase(dbPath);
  const invitePath = createAdmin(db, email);
  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0 });
  return { db, invitePath, url: app.url };
}

test("create-admin yields an Invite link that serves a set-password form; unknown tokens 404", async () => {
  const { invitePath, url } = await setup();

  const ok = await fetch(url + invitePath);
  expect(ok.status).toBe(200);
  expect(await ok.text()).toContain("<form");

  expect((await fetch(`${url}/invite/not-a-real-token`)).status).toBe(404);
});


test("Admin redeems the Invite, signs in with the password and is recognised on /me", async () => {
  const { invitePath, url } = await setup("admin@example.com");

  const redeem = await fetch(url + invitePath, { ...form({ password: "correct horse battery" }), redirect: "manual" });
  expect(redeem.status).toBe(303);

  const signin = await fetch(`${url}/signin`, form({ email: "admin@example.com", password: "correct horse battery" }));
  expect(signin.status).toBe(200);
  const cookie = cookieOf(signin);
  expect(cookie).not.toBe("");

  const me = await fetch(`${url}/me`, { headers: { cookie } });
  expect(me.status).toBe(200);
  expect(await me.json()).toMatchObject({ email: "admin@example.com", isAdmin: true });
});

async function signedInCookie(url: string, invitePath: string, email = "admin@example.com") {
  await fetch(url + invitePath, form({ password: "correct horse battery" }));
  return cookieOf(await fetch(`${url}/signin`, form({ email, password: "correct horse battery" })));
}

test("setting the password through an Invite signs the User in and lands on the Launcher", async () => {
  const { invitePath, url } = await setup();

  const redeem = await fetch(url + invitePath, { ...form({ password: "correct horse battery" }), redirect: "manual" });
  expect(redeem.status).toBe(303);
  expect(redeem.headers.get("location")).toBe("/");

  const home = await fetch(`${url}/`, { headers: { cookie: cookieOf(redeem) }, redirect: "manual" });
  expect(home.status).toBe(200);
  expect(await home.text()).toContain("Your apps");
});

test("signing out ends the session", async () => {
  const { invitePath, url } = await setup();
  const cookie = await signedInCookie(url, invitePath);

  const out = await fetch(`${url}/signout`, { method: "POST", headers: { cookie } });
  expect(out.status).toBe(200);

  expect((await fetch(`${url}/me`, { headers: { cookie } })).status).toBe(401);
});

test("an Invite can be redeemed only once", async () => {
  const { invitePath, url } = await setup();
  expect((await fetch(url + invitePath, { ...form({ password: "correct horse battery" }), redirect: "manual" })).status).toBe(303);

  const again = await fetch(url + invitePath, form({ password: "another long password" }));
  expect(again.status).toBe(404);
  expect((await fetch(url + invitePath)).status).toBe(404);

  const signin = await fetch(`${url}/signin`, form({ email: "admin@example.com", password: "another long password" }));
  expect(signin.status).toBe(401);
});

test("a too-short password is rejected and leaves the Invite usable", async () => {
  const { invitePath, url } = await setup();
  expect((await fetch(url + invitePath, form({ password: "short" }))).status).toBe(400);
  expect((await fetch(url + invitePath, { ...form({ password: "correct horse battery" }), redirect: "manual" })).status).toBe(303);
});

test("sign-in is refused for a wrong password, an unknown email, and an Admin who has not redeemed their Invite", async () => {
  const { invitePath, url } = await setup();

  const before = await fetch(`${url}/signin`, form({ email: "admin@example.com", password: "anything at all" }));
  expect(before.status).toBe(401);

  await fetch(url + invitePath, form({ password: "correct horse battery" }));
  const wrong = await fetch(`${url}/signin`, form({ email: "admin@example.com", password: "wrong password here" }));
  const unknown = await fetch(`${url}/signin`, form({ email: "nobody@example.com", password: "correct horse battery" }));

  expect(wrong.status).toBe(401);
  expect(unknown.status).toBe(401);
  expect(wrong.headers.getSetCookie()).toEqual([]);
  expect(await wrong.text()).toBe(await unknown.text());
});

test("create-admin refuses an email that already exists", async () => {
  const { db } = await setup("admin@example.com");
  expect(() => createAdmin(db, "ADMIN@example.com")).toThrow();
});

test("the sign-in page links to a Forgot password page that says to ask an admin", async () => {
  const { url } = await setup();

  expect(await (await fetch(`${url}/signin`)).text()).toContain('href="/forgot-password"');
  expect(await (await fetch(`${url}/forgot-password`)).text()).toContain("Ask a Garmr admin");
});
