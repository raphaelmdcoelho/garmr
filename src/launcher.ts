import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { accessFor } from "./access.js";
import { listClients } from "./clients.js";
import { escapeHtml, page } from "./html.js";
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
      .map((c) => `<li class="gr-card"><div class="gr-card__body"><a href="${escapeHtml(c.loginUrl ?? `${new URL(c.redirectUris[0]!).origin}/`)}">${escapeHtml(c.name)}</a></div></li>`)
      .join("");
    const admin = user.isAdmin
      ? `<h2>Admin</h2><div class="gr-cluster"><a href="/admin/clients">Register a Client App</a><a href="/admin/access">Grant access</a><a href="/admin/users">Users</a><a href="/admin/audit">Audit log</a><a href="/admin/help">Help</a></div>`
      : "";
    return reply
      .header("cache-control", "no-store")
      .type("text/html")
      .send(page("Garmr", `<h1>Your apps</h1>${apps.length ? `<ul class="gr-grid">${links}</ul>` : "<p>You don't have access to any apps yet. Ask an admin.</p>"}${admin}<div class="gr-cluster"><a href="/account/passkeys">Passkeys</a><form method="post" action="/signout"><button class="gr-button" data-variant="secondary">Sign out</button></form></div>`));
  });
}
