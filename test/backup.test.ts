import { afterEach, describe, expect, test, vi } from "vitest";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createUser } from "../src/admin.js";
import { backupTo, startBackupSchedule } from "../src/backup.js";
import { startApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { PASSWORD, TEST_SECRET_KEY, closeApps, cookieOf, form, registerClient, setup } from "./helpers.js";

const tmp = () => mkdtempSync(join(tmpdir(), "garmr-backup-"));

test("a backup taken while Garmr is running holds every committed row and is a valid database", () => {
  const { db, schemaVersion } = openDatabase(join(tmp(), "garmr.db"));
  createUser(db, "alice@example.com", false, "test"); // committed, but still in the WAL file, not the main file
  createUser(db, "bob@example.com", false, "test");

  const file = backupTo(db, tmp(), () => Date.UTC(2026, 11, 15, 3, 0, 0));

  expect(basename(file)).toBe("garmr-20261215T030000Z.db");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const copy = new DatabaseSync(file, { readOnly: true });
  expect(copy.prepare("SELECT email FROM users ORDER BY id").all().map((r) => r.email)).toEqual(["alice@example.com", "bob@example.com"]);
  expect(copy.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  expect(copy.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({ v: schemaVersion });
  copy.close();
});

test("only the newest backups are kept, and files that are not Garmr backups are left alone", () => {
  const { db } = openDatabase(join(tmp(), "garmr.db"));
  const dir = tmp();
  writeFileSync(join(dir, "notes.txt"), "mine");
  writeFileSync(join(dir, "garmr-latest.db"), "not a timestamped backup");
  const day = (n: number) => () => Date.UTC(2026, 11, n, 3, 0, 0);

  for (const n of [3, 1, 5, 2, 4]) backupTo(db, dir, day(n), 3); // out of order on purpose

  expect(readdirSync(dir).sort()).toEqual([
    "garmr-20261203T030000Z.db",
    "garmr-20261204T030000Z.db",
    "garmr-20261205T030000Z.db",
    "garmr-latest.db",
    "notes.txt",
  ]);
});

test("a failed backup leaves no partial file behind", () => {
  const { db } = openDatabase(join(tmp(), "garmr.db"));
  const dir = tmp();
  db.close(); // makes the backup fail after the target file is created

  expect(() => backupTo(db, dir)).toThrow();

  expect(readdirSync(dir)).toEqual([]);
});

describe("nightly schedule", () => {
  afterEach(() => vi.restoreAllMocks());
  afterEach(() => vi.useRealTimers());
  const HOUR = 3_600_000;

  test("a timer that fires a millisecond early still makes exactly one backup per night", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 15, 2, 0, 0) });
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => realSetTimeout(fn, Math.max(0, (ms ?? 0) - 1))) as typeof setTimeout);
    const { db } = openDatabase(join(tmp(), "garmr.db"));
    const dir = join(tmp(), "backups");
    const stop = startBackupSchedule(db, { dir });

    await vi.advanceTimersByTimeAsync(3 * 24 * HOUR);
    stop();

    expect(readdirSync(dir)).toEqual(["garmr-20261215T030000Z.db", "garmr-20261216T030000Z.db", "garmr-20261217T030000Z.db"]);
  });

  test("backs up at 03:00 UTC every night, survives a failed night, and stops when told to", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 15, 2, 0, 0) });
    const { db } = openDatabase(join(tmp(), "garmr.db"));
    const dir = join(tmp(), "backups");
    writeFileSync(dir, "a file where the directory should be"); // makes the first night fail
    const errors: unknown[] = [];
    const stop = startBackupSchedule(db, { dir, onError: (e) => errors.push(e) });

    await vi.advanceTimersByTimeAsync(0.9 * HOUR); // 02:54
    expect(errors).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(0.2 * HOUR); // 03:06: first night ran and failed
    expect(errors).toHaveLength(1);
    rmSync(dir); // the operator fixes the mount

    await vi.advanceTimersByTimeAsync(24 * HOUR); // next night
    expect(errors).toHaveLength(1);
    expect(readdirSync(dir)).toEqual(["garmr-20261216T030000Z.db"]);

    stop();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(readdirSync(dir)).toEqual(["garmr-20261216T030000Z.db"]);
  });
});

test("a running Garmr makes the nightly backup when a backup directory is configured", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.UTC(2026, 11, 15, 2, 0, 0) });
  try {
    const dir = join(tmp(), "backups");
    const app = await startApp({ dbPath: join(tmp(), "garmr.db"), port: 0, secretKey: TEST_SECRET_KEY, backupDir: dir });

    await vi.advanceTimersByTimeAsync(2 * 3_600_000);

    expect(readdirSync(dir)).toEqual(["garmr-20261215T030000Z.db"]);
    await app.close();
    await vi.advanceTimersByTimeAsync(48 * 3_600_000);
    expect(readdirSync(dir)).toEqual(["garmr-20261215T030000Z.db"]); // closing Garmr stopped the schedule
  } finally {
    vi.useRealTimers();
  }
});

describe("restore", () => {
  afterEach(closeApps);

  test("a backup restores into a working Garmr, and only with the same server key", async () => {
    const w = await setup();
    await registerClient(w.url, w.adminCookie, { name: "Notes", redirect_uris: "https://notes.example.com/cb" });
    const jwksBefore = await (await fetch(`${w.url}/oidc/jwks`)).json();

    // Back up through a second connection while Garmr is still running, as `garmr backup` does.
    const { db } = openDatabase(w.dbPath);
    const file = backupTo(db, tmp());
    db.close();
    await closeApps();

    const restoredPath = join(tmp(), "garmr.db");
    copyFileSync(file, restoredPath);
    const options = { dbPath: restoredPath, port: 0, baseUrl: "https://auth.example.com" };

    const wrongKey = Buffer.alloc(32, 9).toString("base64");
    await expect(startApp({ ...options, secretKey: wrongKey })).rejects.toThrow();

    const app = await startApp({ ...options, secretKey: TEST_SECRET_KEY });
    try {
      const signin = await fetch(`${app.url}/signin`, form({ email: "admin@example.com", password: PASSWORD }));
      expect(signin.status).toBe(200);
      const clients = await fetch(`${app.url}/admin/clients`, { headers: { cookie: cookieOf(signin) } });
      expect(await clients.text()).toContain("Notes");
      expect(await (await fetch(`${app.url}/oidc/jwks`)).json()).toEqual(jwksBefore);
    } finally {
      await app.close();
    }
  });
});
