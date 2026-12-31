import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { createAdmin } from "../src/admin.js";
import { openDatabase } from "../src/db.js";
import { TEST_SECRET_KEY, form } from "./helpers.js";

const PASSWORD = "correct horse battery";
const MINUTE = 60_000;
let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** Garmr with one Admin (admin@example.com) who has set a password. Requests carry a client IP via X-Forwarded-For. */
async function setup() {
  const clock = { now: Date.now() };
  const dbPath = join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
  const { db } = openDatabase(dbPath);
  const invite = createAdmin(db, "admin@example.com", () => clock.now);
  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0, trustProxy: true, now: () => clock.now });
  const url = app.url;
  await fetch(url + invite, form({ password: PASSWORD }));

  const signin = (email: string, password: string, ip = "198.51.100.1") => {
    const f = form({ email, password });
    return fetch(`${url}/signin`, { ...f, headers: { ...f.headers, "x-forwarded-for": ip } });
  };
  return { url, clock, signin };
}

test("five failed sign-ins for one email lock it for 15 minutes, even for the right password", async () => {
  const { clock, signin } = await setup();

  for (let i = 0; i < 5; i++) expect((await signin("admin@example.com", "wrong password!!")).status).toBe(401);

  const locked = await signin("admin@example.com", PASSWORD);
  expect(locked.status).toBe(429);
  expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);

  clock.now += 15 * MINUTE + 1;
  expect((await signin("admin@example.com", PASSWORD)).status).toBe(200);
});

test("one IP failing across many emails is locked out; other IPs and the lock on unknown emails behave the same", async () => {
  const { signin } = await setup();

  for (let i = 0; i < 20; i++) expect((await signin(`nobody${i}@example.com`, "wrong password!!")).status).toBe(401);

  expect((await signin("admin@example.com", PASSWORD)).status).toBe(429);
  expect((await signin("admin@example.com", PASSWORD, "203.0.113.9")).status).toBe(200);
});

test("unknown emails are locked after five failures just like known ones", async () => {
  const { signin } = await setup();
  for (let i = 0; i < 5; i++) await signin("ghost@example.com", "wrong password!!");
  expect((await signin("ghost@example.com", "wrong password!!")).status).toBe(429);
});

test("a successful sign-in clears the email's failure count", async () => {
  const { signin } = await setup();
  for (let i = 0; i < 4; i++) await signin("admin@example.com", "wrong password!!");
  expect((await signin("admin@example.com", PASSWORD)).status).toBe(200);
  for (let i = 0; i < 4; i++) expect((await signin("admin@example.com", "wrong password!!")).status).toBe(401);
});

test("repeated bad Invite tokens from one IP are throttled", async () => {
  const { url } = await setup();
  const probe = (ip: string) => fetch(`${url}/invite/not-a-real-token`, { headers: { "x-forwarded-for": ip } });

  for (let i = 0; i < 20; i++) expect((await probe("198.51.100.7")).status).toBe(404);

  expect((await probe("198.51.100.7")).status).toBe(429);
  expect((await probe("203.0.113.9")).status).toBe(404);
});

test("a burst of parallel sign-in attempts cannot beat the limit", async () => {
  const { signin } = await setup();

  const statuses = (await Promise.all(Array.from({ length: 10 }, () => signin("admin@example.com", "wrong password!!")))).map(
    (r) => r.status,
  );

  expect(statuses.filter((s) => s === 401)).toHaveLength(5);
  expect(statuses.filter((s) => s === 429)).toHaveLength(5);
});

test("a valid Invite still works from an IP that is blocked for bad tokens", async () => {
  const clock = { now: Date.now() };
  const dbPath = join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
  const { db } = openDatabase(dbPath);
  const invite = createAdmin(db, "admin@example.com", () => clock.now);
  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0, trustProxy: true, now: () => clock.now });
  const headers = { "x-forwarded-for": "198.51.100.7" };

  for (let i = 0; i < 20; i++) await fetch(`${app.url}/invite/not-a-real-token`, { headers });
  expect((await fetch(`${app.url}/invite/not-a-real-token`, { headers })).status).toBe(429);

  const f = form({ password: PASSWORD });
  const redeem = await fetch(app.url + invite, { ...f, headers: { ...f.headers, ...headers }, redirect: "manual" });
  expect(redeem.status).toBe(303);
});
