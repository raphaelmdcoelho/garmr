import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { createUser, deleteInvitedUser, reissueInvite } from "./admin.js";
import { accessFor, setAccess } from "./access.js";
import { latestAudit } from "./audit.js";
import { escapeHtml, page as layout } from "./html.js";
import { createClient, deleteClient, listClients, updateClient } from "./clients.js";
import type { RouteOptions } from "./routes.js";
import { currentUser } from "./session.js";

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
type ClientBody = { name?: string; redirect_uris?: string; login_url?: string; logout_url?: string };
function parseClientForm(body: ClientBody | undefined) {
  const name = (body?.name ?? "").trim();
  const uris = (body?.redirect_uris ?? "").split(/\s+/).filter(Boolean);
  if (!name || name.length > 100) return "Invalid name";
  if (!uris.length || !uris.every(isValidRedirectUri)) return "Invalid redirect URL";
  // Both must stay on the app's own origin: the logout notice carries the app's credentials, and the Launcher must not point elsewhere.
  const origins = new Set(uris.map((u) => new URL(u).origin));
  const optionalUrl = (raw: string | undefined) => {
    const v = (raw ?? "").trim();
    return !v ? null : isValidRedirectUri(v) && origins.has(new URL(v).origin) ? v : undefined;
  };
  const loginUrl = optionalUrl(body?.login_url);
  const logoutUrl = optionalUrl(body?.logout_url);
  if (loginUrl === undefined) return "Invalid login URL: it must be on the same origin as a redirect URL";
  if (logoutUrl === undefined) return "Invalid logout URL: it must be on the same origin as a redirect URL";
  return { name, uris, urls: { loginUrl, logoutUrl } };
}

const urlFields = (prefix: string, loginUrl: string | null, logoutUrl: string | null) =>
  `<div class="gr-field"><label class="gr-field__label" for="${prefix}-login">Login URL (optional): the Launcher opens the app here</label>
<input class="gr-text-field" id="${prefix}-login" name="login_url" value="${escapeHtml(loginUrl ?? "")}"></div>
<div class="gr-field"><label class="gr-field__label" for="${prefix}-logout">Logout URL (optional): Garmr tells the app here when someone signs out</label>
<input class="gr-text-field" id="${prefix}-logout" name="logout_url" value="${escapeHtml(logoutUrl ?? "")}"></div>`;

const page = (body: string) => layout("Garmr admin", body);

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

    admin.get<{ Querystring: { q?: string } }>("/admin/users", async (req, reply) => {
      const q = (typeof req.query.q === "string" ? req.query.q : "").trim().slice(0, 100);
      const users = db.prepare(`SELECT id, email, is_admin, password_hash IS NOT NULL AS has_password FROM users
        WHERE ?1 = '' OR instr(lower(email), lower(?1)) > 0 OR instr(lower(COALESCE(name, '')), lower(?1)) > 0 ORDER BY id`).all({ 1: q });
      const rows = users
        .map(
          (u) => `<li class="gr-cluster" data-justify="between">${escapeHtml(String(u.email))}${u.is_admin ? " (Admin)" : ""}${u.has_password ? "" : " — invited"}
<div class="gr-cluster"><form method="post" action="/admin/users/${u.id}/invite"><button class="gr-button" data-variant="secondary">Re-issue Invite</button></form>${u.has_password ? "" : `
<form method="post" action="/admin/users/${u.id}/invite/delete"><button class="gr-button" data-variant="danger">Delete</button></form>`}</div></li>`,
        )
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Users</h1>
<form method="get" action="/admin/users" class="gr-cluster" style="align-items:flex-end" role="search"><div class="gr-field"><label class="gr-field__label" for="user-search">Search by email or name</label>
<input class="gr-text-field" id="user-search" type="search" name="q" value="${escapeHtml(q)}" autofocus></div><div><button class="gr-button" data-variant="secondary">Search</button>${q ? ' <a href="/admin/users">Clear</a>' : ""}</div></form>
<ul class="gr-stack">${rows || "<li>No Users match.</li>"}</ul>
<h2>Create a User</h2>
<form method="post" action="/admin/users" class="gr-stack"><div class="gr-field"><label class="gr-field__label" for="new-email">Email</label>
<input class="gr-text-field" id="new-email" type="email" name="email" required></div><div><button class="gr-button">Create</button></div></form>
<p><a href="/admin/clients">Client Apps</a> · <a href="/admin/access">Access</a> · <a href="/admin/audit">Audit log</a> · <a href="/admin/help">Help</a> · <a href="/">Launcher</a></p>`),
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

    admin.post<{ Params: { id: string } }>("/admin/users/:id/invite/delete", async (req, reply) => {
      if (!deleteInvitedUser(db, Number(req.params.id), actor(req), now)) return reply.code(404).send("No invited User with that id");
      return reply.redirect("/admin/users", 303);
    });

    admin.get<{ Querystring: { q?: string; page?: string } }>("/admin/clients", async (req, reply) => {
      const q = (typeof req.query.q === "string" ? req.query.q : "").trim().slice(0, 100);
      const matches = listClients(db).filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));
      // The carousel shows one Client App per page; grass-ds has no carousel, so its pagination is the control.
      const page_ = Math.min(Math.max(Number.parseInt(String(req.query.page), 10) || 1, 1), matches.length || 1);
      const apps = matches.slice(page_ - 1, page_);
      const href = (n: number) => `/admin/clients?${new URLSearchParams({ ...(q && { q }), page: String(n) })}`;
      const step = (label: string, n: number, on: boolean) => `<li class="gr-pagination__item"><a class="gr-pagination__link"${on ? ` href="${href(n)}"` : ' aria-disabled="true"'}>${label}</a></li>`;
      const pager = `<nav class="gr-pagination" aria-label="Client Apps"><ul class="gr-pagination__list">${step("Previous", page_ - 1, page_ > 1)}${matches.map((_, i) => `<li class="gr-pagination__item"><a class="gr-pagination__link" href="${href(i + 1)}"${i + 1 === page_ ? ' aria-current="page"' : ""}>${i + 1}</a></li>`).join("")}${step("Next", page_ + 1, page_ < matches.length)}</ul></nav>`;
      const rows = apps
        .map((c) => `<li class="gr-card"><div class="gr-card__header"><h3 class="gr-card__title">${escapeHtml(c.name)}</h3> <code>${escapeHtml(c.clientId)}</code></div>
<div class="gr-card__body gr-stack">${c.hasSecret ? "" : "<strong>has no usable secret: delete it and register it again</strong>"}
<form method="post" action="/admin/clients/${c.id}" class="gr-stack"><div class="gr-field"><label class="gr-field__label" for="name-${c.id}">Name</label>
<input class="gr-text-field" id="name-${c.id}" name="name" value="${escapeHtml(c.name)}" required></div>
<div class="gr-field"><label class="gr-field__label" for="uris-${c.id}">Redirect URLs, one per line</label>
<textarea class="gr-text-field" id="uris-${c.id}" name="redirect_uris" required>${escapeHtml(c.redirectUris.join("\n"))}</textarea></div>${urlFields(`c${c.id}`, c.loginUrl, c.logoutUrl)}<div><button class="gr-button">Save</button></div></form></div>
<form method="post" action="/admin/clients/${c.id}/delete" class="gr-card__footer"><button class="gr-button" data-variant="danger">Delete</button></form></li>`)
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Client Apps</h1>
<form method="get" action="/admin/clients" class="gr-cluster" style="align-items:flex-end" role="search"><div class="gr-field"><label class="gr-field__label" for="client-search">Search by name</label>
<input class="gr-text-field" id="client-search" type="search" name="q" value="${escapeHtml(q)}"></div><div><button class="gr-button" data-variant="secondary">Search</button>${q ? ' <a href="/admin/clients">Clear</a>' : ""}</div></form>
${apps.length ? `<ul>${rows}</ul>${pager}` : "<p>No Client Apps match.</p>"}
<h2>Register a Client App</h2>
<form method="post" action="/admin/clients" class="gr-stack"><div class="gr-field"><label class="gr-field__label" for="new-name">Name</label>
<input class="gr-text-field" id="new-name" name="name" required></div>
<div class="gr-field"><label class="gr-field__label" for="new-uris">Redirect URLs, one per line</label>
<textarea class="gr-text-field" id="new-uris" name="redirect_uris" required></textarea></div>${urlFields("new", null, null)}<div><button class="gr-button">Register</button></div></form>
<p><a href="/admin/users">Back to Users</a></p>`),
      );
    });

    admin.post<{ Body: ClientBody }>("/admin/clients", async (req, reply) => {
      const form = parseClientForm(req.body);
      if (typeof form === "string") return reply.code(400).send(form);
      const { name, uris, urls } = form;
      const { clientId, secret } = createClient(db, name, uris, urls, actor(req), secretKey, now);
      return reply.type("text/html").send(
        page(`<h1>${escapeHtml(name)} registered</h1>
<p>Client ID: <code>${escapeHtml(clientId)}</code></p>
<p>Client secret, shown only now: <code id="client-secret">${escapeHtml(secret)}</code></p>
<p><a href="/admin/access">Grant Users access to it</a> · <a href="/admin/clients">Back to Client Apps</a></p>`),
      );
    });

    admin.post<{ Params: { id: string }; Body: ClientBody }>("/admin/clients/:id", async (req, reply) => {
      const form = parseClientForm(req.body);
      if (typeof form === "string") return reply.code(400).send(form);
      if (!updateClient(db, Number(req.params.id), form.name, form.uris, form.urls, actor(req), now)) return reply.code(404).send("No such Client App");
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
            .map((a) => `<label class="gr-checkbox-label"><input class="gr-checkbox" type="checkbox" name="app_${a.id}"${allowed.has(a.id) ? " checked" : ""}><span>${escapeHtml(a.name)}</span></label>`)
            .join(" ");
          return `<form method="post" action="/admin/users/${u.id}/access" class="gr-card"><div class="gr-card__header"><h3 class="gr-card__title">${escapeHtml(String(u.email))}</h3></div><div class="gr-card__body gr-cluster">${boxes}</div><div class="gr-card__footer"><button class="gr-button">Save</button></div></form>`;
        })
        .join("");
      return reply.type("text/html").send(
        page(`<h1>Access</h1>${apps.length ? `<div class="gr-stack">${forms}</div>` : "<p>No Client Apps registered yet.</p>"}<p><a href="/admin/users">Back to Users</a></p>`),
      );
    });

    admin.post<{ Params: { id: string }; Body: Record<string, string> }>("/admin/users/:id/access", async (req, reply) => {
      const ids = Object.keys(req.body ?? {}).flatMap((k) => (/^app_\d+$/.test(k) ? [Number(k.slice(4))] : []));
      if (!setAccess(db, Number(req.params.id), ids, actor(req), now)) return reply.code(404).send("No such User");
      return reply.redirect("/admin/access", 303);
    });

    admin.get("/admin/help", async (_req, reply) =>
      reply.type("text/html").send(
        page(`<h1>Admin help</h1>
<h2>Add a new User</h2>
<ol><li>Open <a href="/admin/users">Users</a> and fill in "Create a User" with their email.</li><li>Send them the single-use link shown (valid 7 days). They open it and set a password.</li></ol>
<h2>Give a User access to an app</h2>
<ol><li>Register the app at <a href="/admin/clients">Client Apps</a> (keep the client secret, it is shown once). Fill in the app's login URL and logout URL too: the Launcher opens the app through the first, and Garmr tells the app about sign-outs through the second.</li><li>Open <a href="/admin/access">Access</a>, tick the app on the User's card and press Save.</li></ol>
<h2>A User forgot their password</h2>
<ol><li>Open <a href="/admin/users">Users</a> and press "Re-issue Invite" next to them.</li><li>Send them the new link. Using it sets a new password, ends their sessions and deletes their passkeys.</li></ol>
<h2>Create another Admin</h2>
<p>Only the server command can create an Admin. On the server:</p>
<pre><code>cd /opt/garmr
docker compose exec garmr node dist/cli.js create-admin &lt;email&gt;</code></pre>
<p>It prints a single-use link for the new Admin to set a password. The email must not already be a User.</p>
<h2>An Admin forgot their password (you are locked out)</h2>
<p>You can't use this page, so run on the server:</p>
<pre><code>cd /opt/garmr
docker compose exec garmr node dist/cli.js reset-password &lt;admin-email&gt;</code></pre>
<p>Open the printed link, set a new password, then sign in. Your passkeys are deleted and you register new ones at <a href="/account/passkeys">Passkeys</a>.</p>
<p><a href="/admin/users">Back to Users</a></p>`),
      ),
    );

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
