import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.js";

export const DEFAULT_KEEP = 14;

const BACKUP_NAME = /^garmr-\d{8}T\d{6}Z\.db$/;

/**
 * Writes a consistent copy of the live database into `dir` and returns its path. VACUUM INTO reads a snapshot
 * (including what is still in the WAL file), unlike copying the file. The copy is private to the owner and only
 * gets its final name once complete; a failed run leaves nothing behind. Afterwards only the newest `keep`
 * backups stay; other files are never touched.
 */
export function backupTo(db: DatabaseSync, dir: string, now: Clock = Date.now, keep = DEFAULT_KEEP): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date(now()).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const file = join(dir, `garmr-${stamp}.db`);
  const partial = `${file}.partial`;
  try {
    writeFileSync(partial, "", { mode: 0o600 }); // VACUUM INTO accepts an empty file
    db.prepare("VACUUM INTO ?").run(partial);
    renameSync(partial, file);
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  }
  const backups = readdirSync(dir).filter((f) => BACKUP_NAME.test(f)).sort(); // names sort by time
  for (const old of backups.slice(0, Math.max(0, backups.length - keep))) rmSync(join(dir, old));
  return file;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ScheduleOptions {
  dir: string;
  keep?: number;
  /** Hour of day, UTC, to run at. */
  hourUtc?: number;
  now?: Clock;
  /** Called when a night's backup fails; the schedule carries on with the next night. */
  onError?: (err: unknown) => void;
}

/** Runs `backupTo` every night at `hourUtc` (default 03:00 UTC). Returns a function that stops it. */
export function startBackupSchedule(db: DatabaseSync, { dir, keep, hourUtc = 3, now = Date.now, onError = console.error }: ScheduleOptions) {
  const t = new Date(now());
  const today = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), hourUtc);
  // The scheduled time, not the clock, names each backup and sets the next run, so a timer that fires a moment
  // early cannot run twice, and a night missed while the machine slept is skipped, not replayed.
  let target = today > now() ? today : today + DAY_MS;
  let timer: NodeJS.Timeout;
  const arm = () => {
    timer = setTimeout(() => {
      try {
        backupTo(db, dir, () => target, keep);
      } catch (err) {
        onError(err);
      }
      do target += DAY_MS;
      while (target <= now());
      arm();
    }, Math.max(0, target - now()));
    timer.unref(); // never keeps the process alive on its own
  };
  arm();
  return () => clearTimeout(timer);
}
