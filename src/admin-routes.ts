import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { createUser, issueInvite } from "./admin.js";
import { latestAudit, recordAudit } from "./audit.js";
import { transaction } from "./db.js";
import type { RouteOptions } from "./routes.js";
import { currentUser } from "./session.js";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const page = (body: string) => `<!doctype html><title>Garmr admin</title>${body}`;

/** Every route registered here is Admin-only, same-origin for writes, and never cached. */
export function registerAdminRoutes(server: FastifyInstance, db: DatabaseSync, { now, baseUrl }: RouteOptions) {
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
        const { invitePath } = transaction(db, () => {
          const created = createUser(db, email, false, now);
          recordAudit(db, now, actor(req), "user.create", email);
          return created;
        });
        return reply.type("text/html").send(inviteLinkPage(email, invitePath));
      } catch (err) {
        if (/UNIQUE/.test((err as Error).message)) return reply.code(409).send("A User with that email already exists");
        throw err;
      }
    });

    admin.post<{ Params: { id: string } }>("/admin/users/:id/invite", async (req, reply) => {
      const user = db.prepare("SELECT id, email FROM users WHERE id = ?").get(Number(req.params.id)) as
        | { id: number; email: string }
        | undefined;
      if (!user) return reply.code(404).send("No such User");
      const path = transaction(db, () => {
        recordAudit(db, now, actor(req), "invite.reissue", user.email);
        return issueInvite(db, user.id, now);
      });
      return reply.type("text/html").send(inviteLinkPage(user.email, path));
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
