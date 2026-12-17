import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createAdmin, INVITE_TTL_MS, reissueInvite } from "./admin.js";
import { backupTo } from "./backup.js";
import { openDatabase } from "./db.js";

const [command, arg] = process.argv.slice(2);

if (command !== "create-admin" && command !== "reset-password" && command !== "backup") {
  console.error("Usage: garmr create-admin <email> | garmr reset-password <email> | garmr backup [dir]");
  process.exit(1);
}

const dbPath = process.env.GARMR_DB_PATH ?? "data/garmr.db";
if (command === "backup" && !existsSync(dbPath)) {
  // Opening would create and migrate an empty database, and "back it up" as if it were the real one.
  console.error(`No database at ${dbPath}; set GARMR_DB_PATH to the live database`);
  process.exit(1);
}
mkdirSync(dirname(dbPath), { recursive: true });
const { db } = openDatabase(dbPath);

if (command === "backup") {
  const dir = arg ?? process.env.GARMR_BACKUP_DIR;
  if (!dir) {
    console.error("Give a directory (garmr backup <dir>) or set GARMR_BACKUP_DIR");
    process.exit(1);
  }
  console.log(`Backup written to ${backupTo(db, dir)}`);
} else if (command === "reset-password") {
  const user = arg && (db.prepare("SELECT id FROM users WHERE email = ?").get(arg) as { id: number } | undefined);
  const invite = user && reissueInvite(db, user.id, "cli");
  if (!invite) {
    console.error("Usage: garmr reset-password <email> (of an existing User)");
    process.exit(1);
  }
  const base = (process.env.GARMR_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  console.log(`Reset link (single-use, valid ${INVITE_TTL_MS / 86_400_000} days; replaces every password and passkey):\n${base}${invite.invitePath}`);
} else {
  if (!arg) {
    console.error("Usage: garmr create-admin <email>");
    process.exit(1);
  }
  try {
    const path = createAdmin(db, arg);
    const base = (process.env.GARMR_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
    console.log(`Invite link (single-use, valid ${INVITE_TTL_MS / 86_400_000} days):\n${base}${path}`);
  } catch (err) {
    console.error(`Could not create Admin: ${(err as Error).message}`);
    process.exit(1);
  }
}
