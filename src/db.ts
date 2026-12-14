import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const migrationsDir = fileURLToPath(new URL("./migrations/", import.meta.url));

export function openDatabase(path: string): { db: DatabaseSync; schemaVersion: number } {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)");

  const applied = new Set(
    db.prepare("SELECT version FROM schema_migrations").all().map((r) => Number(r.version)),
  );
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    const match = /^(\d+)_.+\.sql$/.exec(file);
    if (!match) throw new Error(`Invalid migration filename: ${file} (expected NNNN_name.sql)`);
    const version = Number(match[1]);
    if (applied.has(version)) continue;
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(migrationsDir + file, "utf8"));
      db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get();
  return { db, schemaVersion: Number(row?.v ?? 0) };
}

/** Runs fn in a transaction: commits if it returns, rolls back if it throws. Joins one already open. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
