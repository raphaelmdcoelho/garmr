import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { startApp } from "./app.js";

if (process.env.NODE_ENV === "production" && !process.env.GARMR_BASE_URL) {
  throw new Error("GARMR_BASE_URL is required in production (Invite links are built from it)");
}

if (!process.env.GARMR_SECRET_KEY) {
  throw new Error("GARMR_SECRET_KEY is required: 32 random bytes, base64 (openssl rand -base64 32)");
}

const dbPath = process.env.GARMR_DB_PATH ?? "data/garmr.db";
mkdirSync(dirname(dbPath), { recursive: true });

const app = await startApp({
  dbPath,
  baseUrl: process.env.GARMR_BASE_URL,
  secretKey: process.env.GARMR_SECRET_KEY,
  backupDir: process.env.GARMR_BACKUP_DIR,
  // shortcut: trusts one proxy hop and assumes Garmr is only reachable through Caddy (which sets X-Forwarded-For);
  // make it configurable before exposing Garmr any other way.
  trustProxy: true,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "0.0.0.0",
});
console.log(`Garmr listening on ${app.url}`);
if (!process.env.GARMR_BACKUP_DIR) console.warn("GARMR_BACKUP_DIR is not set: no nightly backups will be made");

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => void app.close().then(() => process.exit(0)));
}
