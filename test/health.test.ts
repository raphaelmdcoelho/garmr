import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { TEST_SECRET_KEY } from "./helpers.js";

let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const freshDbPath = () => join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");

test("GET /health responds ok", async () => {
  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath: freshDbPath(), port: 0 });
  const res = await fetch(`${app.url}/health`);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ status: "ok" });
});

test("startup applies migrations once, and restarting on the same database is a no-op", async () => {
  const dbPath = freshDbPath();

  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0 });
  const first = await (await fetch(`${app.url}/health`)).json();
  await app.close();

  app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0 });
  const second = await (await fetch(`${app.url}/health`)).json();

  expect(first.schemaVersion).toBeGreaterThan(0);
  expect(second.schemaVersion).toBe(first.schemaVersion);
});
