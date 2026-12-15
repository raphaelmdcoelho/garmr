import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { createAdmin } from "../src/admin.js";
import { openDatabase } from "../src/db.js";
import { TEST_SECRET_KEY, cookieOf, form } from "./helpers.js";

const PASSWORD = "correct horse battery";
let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setup() {
  const clock = { now: Date.parse("2030-01-02T03:04:05.000Z") };
  const dbPath = join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
  const { db } = openDatabase(dbPath);
  const invite = createAdmin(db, "admin@example.com", () => clock.now);
  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0, baseUrl: "https://auth.example.com", now: () => clock.now });
  const url = app.url;
  await fetch(url + invite, form({ password: PASSWORD }));
  const cookie = cookieOf(await fetch(`${url}/signin`, form({ email: "admin@example.com", password: PASSWORD })));

  const asAdmin = (path: string, data?: Record<string, string>) => {
    const f = data ? form(data) : { method: "GET", headers: {} as Record<string, string> };
    return fetch(url + path, { ...f, headers: { ...f.headers, cookie } });
  };
  return { url, clock, asAdmin, audit: async () => (await asAdmin("/admin/audit")).text() };
}

test("creating a User, re-issuing an Invite and running create-admin are audited with who, what, target and when", async () => {
  const { clock, asAdmin, audit } = await setup();
  clock.now = Date.parse("2030-01-02T04:30:10.000Z");

  await asAdmin("/admin/users", { email: "alice@example.com" });
  await asAdmin("/admin/users/2/invite", {});

  const log = await audit();
  expect(log).toContain("admin.create");
  expect(log).toContain("cli");
  expect(log).toContain("2030-01-02T03:04:05.000Z");
  expect(log).toContain("user.create");
  expect(log).toContain("invite.reissue");
  expect(log).toContain("alice@example.com");
  expect(log).toContain("admin@example.com");
  expect(log).toContain("2030-01-02T04:30:10.000Z");
});

test("a refused action writes no audit entry", async () => {
  const { asAdmin, audit } = await setup();
  await asAdmin("/admin/users", { email: "alice@example.com" });
  expect((await asAdmin("/admin/users", { email: "alice@example.com" })).status).toBe(409);

  expect((await audit()).match(/user\.create/g)).toHaveLength(1);
});

test("only Admins can view the audit log", async () => {
  const { url, asAdmin } = await setup();
  const link = /\/invite\/[\w-]+/.exec(await (await asAdmin("/admin/users", { email: "bob@example.com" })).text())![0];
  await fetch(url + link, form({ password: PASSWORD }));
  const bob = cookieOf(await fetch(`${url}/signin`, form({ email: "bob@example.com", password: PASSWORD })));

  expect((await fetch(`${url}/admin/audit`)).status).toBe(401);
  expect((await fetch(`${url}/admin/audit`, { headers: { cookie: bob } })).status).toBe(403);
});
