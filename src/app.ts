import Fastify from "fastify";
import { startBackupSchedule } from "./backup.js";
import type { Clock } from "./clock.js";
import { openDatabase } from "./db.js";
import { registerAdminRoutes } from "./admin-routes.js";
import { parseSecretKey } from "./secret-box.js";
import { registerAssets } from "./assets.js";
import { registerPasskeyRoutes } from "./passkey-routes.js";
import { registerLauncher } from "./launcher.js";
import { registerOidc } from "./oidc.js";
import { registerRoutes } from "./routes.js";

export interface StartOptions {
  dbPath: string;
  port?: number;
  host?: string;
  /** Public base URL, used to build Invite links. */
  baseUrl?: string;
  /** Server key for secrets kept at rest: 32 bytes, base64 (GARMR_SECRET_KEY). */
  secretKey: string;
  /** Directory for the nightly backup (03:00 UTC); no backups are made when unset. */
  backupDir?: string;
  /** Clock in ms since epoch; injectable so tests can move time. */
  now?: Clock;
  /** Trust one proxy hop (Caddy) for the client IP; leave off when Garmr is reachable directly. */
  trustProxy?: boolean;
}

export interface RunningApp {
  url: string;
  close(): Promise<void>;
}

export async function startApp(opts: StartOptions): Promise<RunningApp> {
  const { db, schemaVersion } = openDatabase(opts.dbPath);
  const server = Fastify({ trustProxy: opts.trustProxy ? (_address: string, hop: number) => hop < 1 : false });
  const now = opts.now ?? Date.now;
  const routeOptions = {
    now,
    baseUrl: opts.baseUrl ?? "http://localhost:3000",
    secretKey: parseSecretKey(opts.secretKey),
  };
  registerAssets(server);
  registerRoutes(server, db, routeOptions);
  registerAdminRoutes(server, db, routeOptions);
  registerPasskeyRoutes(server, db, routeOptions);
  registerLauncher(server, db, routeOptions);
  await registerOidc(server, db, routeOptions);
  server.get("/health", async () => ({ status: "ok", schemaVersion }));
  const url = await server.listen({ port: opts.port ?? 3000, host: opts.host ?? "127.0.0.1" });
  const stopBackups = opts.backupDir ? startBackupSchedule(db, { dir: opts.backupDir, now: opts.now }) : () => {};
  return { url, close: async () => {
      stopBackups();
      await server.close();
      db.close();
    },
  };
}
