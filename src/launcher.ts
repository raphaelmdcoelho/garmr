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
    const adminLinks = [["/admin/clients", "Register a Client App"], ["/admin/access", "Grant access"], ["/admin/users", "Users"], ["/admin/audit", "Audit log"], ["/admin/help", "Help"]]
      .map(([href, label]) => `<span class="gr-badge"><a href="${href}">${label}</a></span>`)
      .join("");
    const admin = user.isAdmin
      ? `<section class="gr-card"><div class="gr-card__header"><h2 class="gr-card__title">Admin</h2></div><div class="gr-card__body"><div class="gr-cluster">${adminLinks}</div></div></section>`
      : "";
    return reply
      .header("cache-control", "no-store")
      .type("text/html")
      .send(page("Garmr", `<img src="/assets/garmr-logo.png" alt="Garmr" style="display:block;margin:0 auto;height:8rem;width:auto"><h1>Your apps</h1>${apps.length ? `<ul class="gr-grid">${links}</ul>` : "<p>You don't have access to any apps yet. Ask an admin.</p>"}${admin}<div class="gr-cluster"><a href="/account/passkeys">Passkeys</a><form method="post" action="/signout"><button class="gr-button" data-variant="secondary">Sign out</button></form></div>`, user.name || user.email));
  });
}
