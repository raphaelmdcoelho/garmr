import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { accessFor } from "./access.js";
import { listClients } from "./clients.js";
import { escapeHtml } from "./html.js";
import type { RouteOptions } from "./routes.js";
import { currentUser } from "./session.js";

/** The Launcher: the Client Apps the signed-in User may open, as links to each app's origin. */
export function registerLauncher(server: FastifyInstance, db: DatabaseSync, { now }: RouteOptions) {
  server.get("/", async (req, reply) => {
    const user = currentUser(db, req, now);
    if (!user) return reply.redirect("/signin?return_to=%2F", 303);
    const allowed = accessFor(db, user.id);
    const apps = listClients(db).filter((c) => c.hasSecret && allowed.has(c.id));
    const links = apps
      .map((c) => `<li><a href="${escapeHtml(new URL(c.redirectUris[0]!).origin)}/">${escapeHtml(c.name)}</a></li>`)
      .join("");
    return reply
      .header("cache-control", "no-store")
      .type("text/html")
      .send(`<!doctype html><title>Garmr</title><h1>Your apps</h1>${apps.length ? `<ul>${links}</ul>` : "<p>You don't have access to any apps yet. Ask an admin.</p>"}<p><a href="/account/passkeys">Passkeys</a></p><form method="post" action="/signout"><button>Sign out</button></form>`);
  });
}
