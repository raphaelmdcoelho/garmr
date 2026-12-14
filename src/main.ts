import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { startApp } from "./app.js";

const dbPath = process.env.GARMR_DB_PATH ?? "data/garmr.db";
mkdirSync(dirname(dbPath), { recursive: true });

const app = await startApp({
  dbPath,
  baseUrl: process.env.GARMR_BASE_URL,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "0.0.0.0",
});
console.log(`Garmr listening on ${app.url}`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => void app.close().then(() => process.exit(0)));
}
