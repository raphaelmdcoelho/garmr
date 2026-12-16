import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.js";
import { createAdapter } from "../src/oidc-adapter.js";

afterEach(() => vi.useRealTimers());

test("provider state expires: a token is gone once its lifetime has passed", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 15, 12, 0, 0) });
  const { db } = openDatabase(join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db"));
  const Adapter = createAdapter(db, Buffer.alloc(32, 1));
  const tokens = new Adapter("AccessToken");
  await tokens.upsert("short", { jti: "short", uid: "u-short" }, 60);
  await tokens.upsert("long", { jti: "long", uid: "u-long" }, 3600);

  expect(await tokens.find("short")).toBeDefined();
  vi.setSystemTime(Date.UTC(2026, 11, 15, 12, 1, 1)); // 61 seconds later

  expect(await tokens.find("short")).toBeUndefined();
  expect(await tokens.findByUid("u-short")).toBeUndefined();
  expect(await tokens.find("long")).toBeDefined();
});
