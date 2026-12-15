import Fastify from "fastify";
import type { Clock } from "./clock.js";
import { openDatabase } from "./db.js";
import { registerAdminRoutes } from "./admin-routes.js";
import { parseSecretKey } from "./secret-box.js";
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
  const routeOptions = { now: opts.now ?? Date.now, baseUrl: opts.baseUrl ?? "http://localhost:3000", secretKey: parseSecretKey(opts.secretKey) };
  registerRoutes(server, db, routeOptions);
  registerAdminRoutes(server, db, routeOptions);
  registerLauncher(server, db, routeOptions);
  await registerOidc(server, db, routeOptions);
  server.get("/health", async () => ({ status: "ok", schemaVersion }));
  const url = await server.listen({ port: opts.port ?? 3000, host: opts.host ?? "127.0.0.1" });
  return { url, close: async () => {
      await server.close();
      db.close();
    },
  };
}
