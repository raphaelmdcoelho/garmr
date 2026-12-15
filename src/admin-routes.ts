import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { createUser, reissueInvite } from "./admin.js";
import { accessFor, setAccess } from "./access.js";
import { latestAudit } from "./audit.js";
import { createClient, deleteClient, listClients, updateClient } from "./clients.js";
import type { RouteOptions } from "./routes.js";
import { currentUser } from "./session.js";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const isValidRedirectUri = (s: string) => {
  try {
    const u = new URL(s);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    return (u.protocol === "https:" || (u.protocol === "http:" && local)) && !u.hash;
  } catch {
    return false;
  }
};

/** Reads and validates the Client App form: returns the fields, or an error message. */
function parseClientForm(body: { name?: string; redirect_uris?: string } | undefined) {
  const name = (body?.name ?? "").trim();
  const uris = (body?.redirect_uris ?? "").split(/\s+/).filter(Boolean);
  if (!name || name.length > 100) return "Invalid name";
  if (!uris.length || !uris.every(isValidRedirectUri)) return "Invalid redirect URL";
  return { name, uris };
}

const page = (body: string) => `<!doctype html><title>Garmr admin</title>${body}`;

/** Every route registered here is Admin-only, same-origin for writes, and never cached. */
export function registerAdminRoutes(server: FastifyInstance, db: DatabaseSync, { now, baseUrl, secretKey }: RouteOptions) {
  const base = baseUrl.replace(/\/$/, "");
  const ownOrigin = new URL(base).origin;

  server.register(async (admin) => {
    admin.addHook("preHandler", async (req, reply) => {
      const user = currentUser(db, req, now);
      if (!user) return reply.code(401).send("Sign in required");
      if (!user.isAdmin) return reply.code(403).send("Admins only");
      // Browsers send Origin on cross-site form posts; refuse any that isn't ours (defence in depth over SameSite).
      const origin = req.headers.origin;
      if (req.method === "POST" && origin && origin !== ownOrigin) {
        return reply.code(403).send("Cross-origin request refused");
      }
    });
    admin.addHook("onSend", async (_req, reply) => void reply.header("cache-control", "no-store"));

    // The preHandler above guarantees a signed-in Admin on every route here.
    const actor = (req: FastifyRequest) => currentUser(db, req, now)!.email;

    const inviteLinkPage = (email: string, path: string) =>
      page(
        `<h1>Invite for ${escapeHtml(email)}</h1>
<p>Send this single-use link to them yourself. It is valid for 7 days and replaces any earlier link.</p>
<p><code>${escapeHtml(base + path)}</code></p><p><a href="/admin/users">Back to Users</a></p>`,
      );

    admin.get("/admin/users", async (_req, reply) => {
      const users = db.prepare("SELECT id, email, is_admin, password_hash IS NOT NULL AS has_password FROM users ORDER BY id").all();
      const rows = users
        .map(
          (u) => `<li>${escapeHtml(String(u.email))}${u.is_admin ? " (Admin)" : ""}${u.has_password ? "" : " — invited"}
<form method="post" action="/admin/users/${u.id}/invite" style="display:inline"><button>Re-issue Invite</button></form></li>`,
        )
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Users</h1><ul>${rows}</ul>
<h2>Create a User</h2>
<form method="post" action="/admin/users"><input type="email" name="email" required><button>Create</button></form>`),
      );
    });

    admin.post<{ Body: { email?: string } }>("/admin/users", async (req, reply) => {
      const email = (req.body?.email ?? "").trim();
      if (!/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 254) return reply.code(400).send("Invalid email");
      try {
        const { invitePath } = createUser(db, email, false, actor(req), now);
        return reply.type("text/html").send(inviteLinkPage(email, invitePath));
      } catch (err) {
        if (/UNIQUE/.test((err as Error).message)) return reply.code(409).send("A User with that email already exists");
        throw err;
      }
    });

    admin.post<{ Params: { id: string } }>("/admin/users/:id/invite", async (req, reply) => {
      const invite = reissueInvite(db, Number(req.params.id), actor(req), now);
      if (!invite) return reply.code(404).send("No such User");
      return reply.type("text/html").send(inviteLinkPage(invite.email, invite.invitePath));
    });

    admin.get("/admin/clients", async (_req, reply) => {
      const rows = listClients(db)
        .map((c) => `<li>${escapeHtml(c.name)} <code>${escapeHtml(c.clientId)}</code>
<form method="post" action="/admin/clients/${c.id}"><input name="name" value="${escapeHtml(c.name)}" required>
<textarea name="redirect_uris" required>${escapeHtml(c.redirectUris.join("\n"))}</textarea><button>Save</button></form>
<form method="post" action="/admin/clients/${c.id}/delete"><button>Delete</button></form></li>`)
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Client Apps</h1><ul>${rows}</ul>
<h2>Register a Client App</h2>
<form method="post" action="/admin/clients"><input name="name" required>
<textarea name="redirect_uris" required placeholder="One redirect URL per line"></textarea><button>Register</button></form>`),
      );
    });

    admin.post<{ Body: { name?: string; redirect_uris?: string } }>("/admin/clients", async (req, reply) => {
      const form = parseClientForm(req.body);
      if (typeof form === "string") return reply.code(400).send(form);
      const { name, uris } = form;
      const { clientId, secret } = createClient(db, name, uris, actor(req), secretKey, now);
      return reply.type("text/html").send(
        page(`<h1>${escapeHtml(name)} registered</h1>
<p>Client ID: <code>${escapeHtml(clientId)}</code></p>
<p>Client secret, shown only now: <code id="client-secret">${escapeHtml(secret)}</code></p>
<p><a href="/admin/clients">Back to Client Apps</a></p>`),
      );
    });

    admin.post<{ Params: { id: string }; Body: { name?: string; redirect_uris?: string } }>("/admin/clients/:id", async (req, reply) => {
      const form = parseClientForm(req.body);
      if (typeof form === "string") return reply.code(400).send(form);
      if (!updateClient(db, Number(req.params.id), form.name, form.uris, actor(req), now)) return reply.code(404).send("No such Client App");
      return reply.redirect("/admin/clients", 303);
    });

    admin.post<{ Params: { id: string } }>("/admin/clients/:id/delete", async (req, reply) => {
      if (!deleteClient(db, Number(req.params.id), actor(req), now)) return reply.code(404).send("No such Client App");
      return reply.redirect("/admin/clients", 303);
    });

    admin.get("/admin/access", async (_req, reply) => {
      const apps = listClients(db);
      const forms = db
        .prepare("SELECT id, email FROM users ORDER BY id")
        .all()
        .map((u) => {
          const allowed = accessFor(db, Number(u.id));
          const boxes = apps
            .map((a) => `<label><input type="checkbox" name="app_${a.id}"${allowed.has(a.id) ? " checked" : ""}> ${escapeHtml(a.name)}</label>`)
            .join(" ");
          return `<form method="post" action="/admin/users/${u.id}/access"><strong>${escapeHtml(String(u.email))}</strong> ${boxes} <button>Save</button></form>`;
        })
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Access</h1>${apps.length ? forms : "<p>No Client Apps registered yet.</p>"}<p><a href="/admin/users">Back to Users</a></p>`),
      );
    });

    admin.post<{ Params: { id: string }; Body: Record<string, string> }>("/admin/users/:id/access", async (req, reply) => {
      const ids = Object.keys(req.body ?? {}).flatMap((k) => (/^app_\d+$/.test(k) ? [Number(k.slice(4))] : []));
      if (!setAccess(db, Number(req.params.id), ids, actor(req), now)) return reply.code(404).send("No such User");
      return reply.redirect("/admin/access", 303);
    });

    admin.get("/admin/audit", async (_req, reply) => {
      const rows = latestAudit(db)
        .map(
          (e) =>
            `<tr><td>${new Date(e.at).toISOString()}</td><td>${escapeHtml(e.actor)}</td><td>${escapeHtml(e.action)}</td><td>${escapeHtml(e.target ?? "")}</td></tr>`,
        )
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Audit log</h1><table><tr><th>When</th><th>Who</th><th>What</th><th>Target</th></tr>${rows}</table>
<p><a href="/admin/users">Back to Users</a></p>`),
      );
    });
  });
}
