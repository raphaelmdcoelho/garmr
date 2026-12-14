import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createAdmin, INVITE_TTL_MS } from "./admin.js";
import { openDatabase } from "./db.js";

const [command, email] = process.argv.slice(2);

if (command !== "create-admin" || !email) {
  console.error("Usage: garmr create-admin <email>");
  process.exit(1);
}

const dbPath = process.env.GARMR_DB_PATH ?? "data/garmr.db";
mkdirSync(dirname(dbPath), { recursive: true });
const { db } = openDatabase(dbPath);

try {
  const path = createAdmin(db, email);
  const base = (process.env.GARMR_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  console.log(`Invite link (single-use, valid ${INVITE_TTL_MS / 86_400_000} days):\n${base}${path}`);
} catch (err) {
  console.error(`Could not create Admin: ${(err as Error).message}`);
  process.exit(1);
}
