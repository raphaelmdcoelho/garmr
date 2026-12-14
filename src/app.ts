import Fastify from "fastify";
import { openDatabase } from "./db.js";
import { registerRoutes } from "./routes.js";

export interface StartOptions {
  dbPath: string;
  port?: number;
  host?: string;
}

export interface RunningApp {
  url: string;
  close(): Promise<void>;
}

export async function startApp(opts: StartOptions): Promise<RunningApp> {
  const { db, schemaVersion } = openDatabase(opts.dbPath);
  const server = Fastify();
  registerRoutes(server, db);
  server.get("/health", async () => ({ status: "ok", schemaVersion }));
  const url = await server.listen({ port: opts.port ?? 3000, host: opts.host ?? "127.0.0.1" });
  return { url, close: async () => {
      await server.close();
      db.close();
    },
  };
}
