import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { createAdmin } from "../src/admin.js";
import { hasAccess } from "../src/access.js";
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
  return { url, adminCookie, clock, dbPath };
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
      fetch(`${url}/admin/clients`, { headers: cookie ? { cookie } : {} }),
      fetch(`${url}/admin/clients`, { ...form({ name: "X", redirect_uris: "https://x.example.com/cb" }), headers: { ...form({}).headers, ...(cookie ? { cookie } : {}) } }),
      fetch(`${url}/admin/access`, { headers: cookie ? { cookie } : {} }),
      fetch(`${url}/admin/users/1/access`, { method: "POST", headers: cookie ? { cookie } : {} }),
    ]);

  expect((await attempts()).map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 401, 401]);
  expect((await attempts(userCookie)).map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 403]);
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

async function registerClient(url: string, cookie: string, data: Record<string, string>) {
  const res = await fetch(`${url}/admin/clients`, { ...form(data), headers: { ...form(data).headers, cookie } });
  const html = await res.text();
  return { res, html, secret: /<code id="client-secret">([^<]+)<\/code>/.exec(html)?.[1] ?? "" };
}

test("registering a Client App shows its secret once, stores only a hash, and is audited", async () => {
  const { url, adminCookie, dbPath } = await setup();

  const { res, secret } = await registerClient(url, adminCookie, {
    name: "Notes",
    redirect_uris: "https://notes.example.com/callback",
  });

  expect(res.status).toBe(200);
  expect(secret.length).toBeGreaterThanOrEqual(32);

  const { db } = openDatabase(dbPath);
  expect(JSON.stringify(db.prepare("SELECT * FROM client_apps").all())).not.toContain(secret);

  const list = await (await fetch(`${url}/admin/clients`, { headers: { cookie: adminCookie } })).text();
  expect(list).toContain("Notes");
  expect(list).not.toContain(secret);

  const audit = await (await fetch(`${url}/admin/audit`, { headers: { cookie: adminCookie } })).text();
  expect(audit).toContain("client.create");
  expect(audit).toContain("Notes");
});

test("a Client App needs a name and valid redirect URLs", async () => {
  const { url, adminCookie } = await setup();
  const status = async (name: string, redirect_uris: string) =>
    (await registerClient(url, adminCookie, { name, redirect_uris })).res.status;

  expect(await status("", "https://a.example.com/cb")).toBe(400);
  expect(await status("A", "")).toBe(400);
  expect(await status("A", "/relative")).toBe(400);
  expect(await status("A", "javascript:alert(1)")).toBe(400);
  expect(await status("A", "http://a.example.com/cb")).toBe(400);
  expect(await status("A", "https://a.example.com/cb#frag")).toBe(400);
  expect(await status("A", "https://a.example.com/cb\nnot a url")).toBe(400);

  expect(await status("A", "https://a.example.com/cb\nhttps://a.example.com/other")).toBe(200);
  expect(await status("B", "http://localhost:3000/cb")).toBe(200);
});

test("an Admin edits and deletes a Client App, keeping its secret on edit, and both are audited", async () => {
  const { url, adminCookie, dbPath } = await setup();
  await registerClient(url, adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/cb" });
  const post = (path: string, data: Record<string, string> = {}) =>
    fetch(url + path, { ...form(data), headers: { ...form(data).headers, cookie: adminCookie } });
  const hashes = () => JSON.stringify(openDatabase(dbPath).db.prepare("SELECT secret_hash FROM client_apps").all());
  const before = hashes();

  expect((await post("/admin/clients/1", { name: "Notes 2", redirect_uris: "https://notes.example.com/new" })).status).toBe(200);
  expect((await post("/admin/clients/1", { name: "Bad", redirect_uris: "http://evil.example.net" })).status).toBe(400);
  expect((await post("/admin/clients/99", { name: "X", redirect_uris: "https://x.example.com/cb" })).status).toBe(404);

  const list = await (await fetch(`${url}/admin/clients`, { headers: { cookie: adminCookie } })).text();
  expect(list).toContain("Notes 2");
  expect(list).toContain("https://notes.example.com/new");
  expect(hashes()).toBe(before);

  expect((await post("/admin/clients/99/delete")).status).toBe(404);
  expect((await post("/admin/clients/1/delete")).status).toBe(200);
  expect(await (await fetch(`${url}/admin/clients`, { headers: { cookie: adminCookie } })).text()).not.toContain("Notes 2");

  const audit = await (await fetch(`${url}/admin/audit`, { headers: { cookie: adminCookie } })).text();
  expect(audit).toContain("client.update");
  expect(audit).toContain("client.delete");
});

/** Sets which Client Apps (by row id) a User may open, as the Access form does. */
const setAccess = (url: string, cookie: string, userId: number, clientIds: number[]) => {
  const body = new URLSearchParams(clientIds.map((id) => [`app_${id}`, "on"])).toString();
  return fetch(`${url}/admin/users/${userId}/access`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body,
  });
};

test("a User has no Access by default; an Admin grants and revokes it, effective immediately", async () => {
  const { url, adminCookie, dbPath } = await setup();
  await createUser(url, adminCookie, "alice@example.com"); // User 2
  await registerClient(url, adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/cb" }); // App 1
  await registerClient(url, adminCookie, { name: "Wiki", redirect_uris: "https://wiki.example.com/cb" }); // App 2
  const { db } = openDatabase(dbPath);

  expect([hasAccess(db, 2, 1), hasAccess(db, 2, 2)]).toEqual([false, false]);

  expect((await setAccess(url, adminCookie, 2, [1])).status).toBe(200);
  expect([hasAccess(db, 2, 1), hasAccess(db, 2, 2)]).toEqual([true, false]);
  expect(hasAccess(db, 1, 1)).toBe(false); // Admins get no automatic Access

  await setAccess(url, adminCookie, 2, [2]);
  expect([hasAccess(db, 2, 1), hasAccess(db, 2, 2)]).toEqual([false, true]);

  await setAccess(url, adminCookie, 2, []);
  expect([hasAccess(db, 2, 1), hasAccess(db, 2, 2)]).toEqual([false, false]);
});

test("the Access page shows each User's current Access, and an unknown User is a 404", async () => {
  const { url, adminCookie } = await setup();
  await createUser(url, adminCookie, "alice@example.com"); // User 2
  await registerClient(url, adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/cb" }); // App 1
  await registerClient(url, adminCookie, { name: "Wiki", redirect_uris: "https://wiki.example.com/cb" }); // App 2
  await setAccess(url, adminCookie, 2, [1]);

  const page = await (await fetch(`${url}/admin/access`, { headers: { cookie: adminCookie } })).text();
  const aliceForm = /<form[^>]*\/admin\/users\/2\/access[\s\S]*?<\/form>/.exec(page)?.[0] ?? "";
  expect(aliceForm).toContain("alice@example.com");
  expect(aliceForm).toMatch(/name="app_1"[^>]*checked/);
  expect(aliceForm).not.toMatch(/name="app_2"[^>]*checked/);

  expect((await setAccess(url, adminCookie, 99, [1])).status).toBe(404);
});

test("granting and revoking Access are audited, and saving without changes is not", async () => {
  const { url, adminCookie } = await setup();
  await createUser(url, adminCookie, "alice@example.com"); // User 2
  await registerClient(url, adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/cb" }); // App 1
  const audit = async () => await (await fetch(`${url}/admin/audit`, { headers: { cookie: adminCookie } })).text();
  const count = (html: string, action: string) => html.split(action).length - 1;

  await setAccess(url, adminCookie, 2, [1]);
  await setAccess(url, adminCookie, 2, [1]); // unchanged
  let log = await audit();
  expect(count(log, "access.grant")).toBe(1);
  expect(log).toContain("alice@example.com → Notes");

  await setAccess(url, adminCookie, 2, []);
  await setAccess(url, adminCookie, 2, []); // unchanged
  log = await audit();
  expect(count(log, "access.revoke")).toBe(1);
  expect(count(log, "access.grant")).toBe(1);
});

test("deleting a Client App drops its grants, even if its id is reused", async () => {
  const { url, adminCookie, dbPath } = await setup();
  await createUser(url, adminCookie, "alice@example.com"); // User 2
  await registerClient(url, adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/cb" }); // App 1
  await setAccess(url, adminCookie, 2, [1]);
  await fetch(`${url}/admin/clients/1/delete`, { method: "POST", headers: { cookie: adminCookie } });
  await registerClient(url, adminCookie, { name: "Wiki", redirect_uris: "https://wiki.example.com/cb" });

  const { db } = openDatabase(dbPath);
  expect(db.prepare("SELECT id FROM client_apps").all()).toEqual([{ id: 1 }]); // the id really was reused
  expect(hasAccess(db, 2, 1)).toBe(false);
});
