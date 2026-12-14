import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { createAdmin } from "../src/admin.js";
import { openDatabase } from "../src/db.js";
import { cookieOf, form } from "./helpers.js";

const PASSWORD = "correct horse battery";
let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** Starts Garmr with one signed-in Admin. `clock` lets a test move time. */
async function setup(clock = { now: Date.now() }) {
  const dbPath = join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
  const { db } = openDatabase(dbPath);
  const adminInvite = createAdmin(db, "admin@example.com", () => clock.now);
  app = await startApp({ dbPath, port: 0, baseUrl: "https://auth.example.com", now: () => clock.now });
  const url = app.url;
  await fetch(url + adminInvite, form({ password: PASSWORD }));
  const adminCookie = cookieOf(await fetch(`${url}/signin`, form({ email: "admin@example.com", password: PASSWORD })));
  return { url, adminCookie, clock };
}

const inviteLinkIn = (html: string) => /https:\/\/auth\.example\.com(\/invite\/[\w-]+)/.exec(html)?.[1] ?? "";

async function createUser(url: string, cookie: string, email: string) {
  const res = await fetch(`${url}/admin/users`, { ...form({ email }), headers: { ...form({ email }).headers, cookie } });
  return { res, link: inviteLinkIn(await res.text()) };
}

test("an Admin creates a User; the User redeems the Invite and signs in as a plain User", async () => {
  const { url, adminCookie } = await setup();

  const { res, link } = await createUser(url, adminCookie, "alice@example.com");
  expect(res.status).toBe(200);
  expect(link).not.toBe("");

  expect((await fetch(url + link, form({ password: PASSWORD }))).status).toBe(200);
  const signin = await fetch(`${url}/signin`, form({ email: "alice@example.com", password: PASSWORD }));
  expect(signin.status).toBe(200);

  const me = await fetch(`${url}/me`, { headers: { cookie: cookieOf(signin) } });
  expect(await me.json()).toMatchObject({ email: "alice@example.com", isAdmin: false });
});

async function signedInUser(url: string, adminCookie: string, email: string) {
  const { link } = await createUser(url, adminCookie, email);
  await fetch(url + link, form({ password: PASSWORD }));
  return cookieOf(await fetch(`${url}/signin`, form({ email, password: PASSWORD })));
}

test("only a signed-in Admin can use the admin screens", async () => {
  const { url, adminCookie } = await setup();
  const userCookie = await signedInUser(url, adminCookie, "bob@example.com");

  const attempts = (cookie?: string) =>
    Promise.all([
      fetch(`${url}/admin/users`, { headers: cookie ? { cookie } : {} }),
      fetch(`${url}/admin/users`, { ...form({ email: "x@example.com" }), headers: { ...form({}).headers, ...(cookie ? { cookie } : {}) } }),
      fetch(`${url}/admin/users/1/invite`, { method: "POST", headers: cookie ? { cookie } : {} }),
    ]);

  expect((await attempts()).map((r) => r.status)).toEqual([401, 401, 401]);
  expect((await attempts(userCookie)).map((r) => r.status)).toEqual([403, 403, 403]);
  expect((await fetch(`${url}/admin/users`, { headers: { cookie: adminCookie } })).status).toBe(200);
  expect(await (await fetch(`${url}/admin/users`, { headers: { cookie: adminCookie } })).text()).toContain("bob@example.com");
});

test("creating a User with an email that already exists is refused", async () => {
  const { url, adminCookie } = await setup();
  await createUser(url, adminCookie, "alice@example.com");
  expect((await createUser(url, adminCookie, "ALICE@example.com")).res.status).toBe(409);
  expect((await createUser(url, adminCookie, "not-an-email")).res.status).toBe(400);
});

test("an unredeemed Invite expires after 7 days", async () => {
  const { url, adminCookie, clock } = await setup();
  const { link } = await createUser(url, adminCookie, "alice@example.com");

  clock.now += 7 * 24 * 60 * 60 * 1000 + 1;

  expect((await fetch(url + link)).status).toBe(404);
  expect((await fetch(url + link, form({ password: PASSWORD }))).status).toBe(404);
});

async function reissue(url: string, cookie: string, userId: number) {
  const res = await fetch(`${url}/admin/users/${userId}/invite`, { method: "POST", headers: { cookie } });
  return { res, link: inviteLinkIn(await res.text()) };
}

test("re-issuing an Invite replaces the old link", async () => {
  const { url, adminCookie } = await setup();
  const { link: first } = await createUser(url, adminCookie, "alice@example.com");

  const { link: second } = await reissue(url, adminCookie, 2);

  expect(second).not.toBe(first);
  expect((await fetch(url + first)).status).toBe(404);
  expect((await fetch(url + second)).status).toBe(200);
});

test("redeeming a re-issued Invite replaces the password and ends the User's sessions", async () => {
  const { url, adminCookie } = await setup();
  const aliceCookie = await signedInUser(url, adminCookie, "alice@example.com");

  const { link } = await reissue(url, adminCookie, 2);

  // Re-issuing alone changes nothing: Alice can still sign in and her session still works.
  expect((await fetch(`${url}/me`, { headers: { cookie: aliceCookie } })).status).toBe(200);

  await fetch(url + link, form({ password: "a brand new password" }));

  expect((await fetch(`${url}/me`, { headers: { cookie: aliceCookie } })).status).toBe(401);
  const old = await fetch(`${url}/signin`, form({ email: "alice@example.com", password: PASSWORD }));
  expect(old.status).toBe(401);
  const fresh = await fetch(`${url}/signin`, form({ email: "alice@example.com", password: "a brand new password" }));
  expect(fresh.status).toBe(200);
});

test("admin POSTs from another origin are refused, and Invite pages are not cacheable", async () => {
  const { url, adminCookie } = await setup();
  const post = (origin?: string) =>
    fetch(`${url}/admin/users`, {
      ...form({ email: "eve@example.com" }),
      headers: { ...form({}).headers, cookie: adminCookie, ...(origin ? { origin } : {}) },
    });

  expect((await post("https://evil.example.net")).status).toBe(403);
  const ok = await post("https://auth.example.com");
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("no-store");
});
