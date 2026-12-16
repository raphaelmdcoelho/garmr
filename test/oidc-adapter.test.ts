import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.js";
import { createAdapter } from "../src/oidc-adapter.js";

afterEach(() => vi.useRealTimers());

const KEY = Buffer.alloc(32, 1);
const dbPath = () => join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
const adapterOn = (path: string, key = KEY) => createAdapter(openDatabase(path).db, key);

test("provider state expires: a token is gone once its lifetime has passed", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 15, 12, 0, 0) });
  const Adapter = adapterOn(dbPath());
  const tokens = new Adapter("AccessToken");
  await tokens.upsert("short", { jti: "short", uid: "u-short" }, 60);
  await tokens.upsert("long", { jti: "long", uid: "u-long" }, 3600);

  expect(await tokens.find("short")).toBeDefined();
  vi.setSystemTime(Date.UTC(2026, 11, 15, 12, 1, 1)); // 61 seconds later

  expect(await tokens.find("short")).toBeUndefined();
  expect(await tokens.findByUid("u-short")).toBeUndefined();
  expect(await tokens.find("long")).toBeDefined();
});

test("provider state survives a restart: a new adapter on the same database finds it", async () => {
  const path = dbPath();
  const before = new (adapterOn(path))("Session");
  await before.upsert("sid", { accountId: "2", uid: "u-1" }, 3600);

  const after = new (adapterOn(path))("Session"); // as after a restart

  expect(await after.find("sid")).toEqual({ accountId: "2", uid: "u-1" });
  expect(await after.findByUid("u-1")).toEqual({ accountId: "2", uid: "u-1" });
});

test("models are kept apart, and a state sealed with another key cannot be read", async () => {
  const path = dbPath();
  await new (adapterOn(path))("Session").upsert("same-id", { n: 1 }, 60);
  await new (adapterOn(path))("AuthorizationCode").upsert("same-id", { n: 2 }, 60);

  expect(await new (adapterOn(path))("Session").find("same-id")).toEqual({ n: 1 });
  expect(await new (adapterOn(path))("AuthorizationCode").find("same-id")).toEqual({ n: 2 });
  await expect(new (adapterOn(path, Buffer.alloc(32, 9)))("Session").find("same-id")).rejects.toThrow();
});

test("consume marks a code as used, upsert replaces, destroy removes", async () => {
  const codes = new (adapterOn(dbPath()))("AuthorizationCode");
  await codes.upsert("c1", { grantId: "g1", userCode: "UC" }, 60);

  expect((await codes.find("c1"))?.consumed).toBeUndefined();
  await codes.consume("c1");
  expect((await codes.find("c1"))?.consumed).toBeTypeOf("number");
  expect(await codes.findByUserCode("UC")).toMatchObject({ grantId: "g1" });

  await codes.upsert("c1", { grantId: "g1" }, 60); // replaced, no longer consumed
  expect((await codes.find("c1"))?.consumed).toBeUndefined();
  await codes.destroy("c1");
  expect(await codes.find("c1")).toBeUndefined();
});

test("revoking a grant removes every token and code issued under it, in any model", async () => {
  const path = dbPath();
  const Adapter = adapterOn(path);
  await new Adapter("AccessToken").upsert("t1", { grantId: "g1" }, 60);
  await new Adapter("AuthorizationCode").upsert("c1", { grantId: "g1" }, 60);
  await new Adapter("AccessToken").upsert("t2", { grantId: "g2" }, 60);
  await new Adapter("Interaction").upsert("i1", { grantId: "g1" }, 60); // a login in progress is not issued under the grant

  await new Adapter("Grant").revokeByGrantId("g1");

  expect(await new Adapter("AccessToken").find("t1")).toBeUndefined();
  expect(await new Adapter("AuthorizationCode").find("c1")).toBeUndefined();
  expect(await new Adapter("AccessToken").find("t2")).toBeDefined();
  expect(await new Adapter("Interaction").find("i1")).toBeDefined();
});
