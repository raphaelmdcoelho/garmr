import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { createAdmin } from "../src/admin.js";
import { openDatabase } from "../src/db.js";

export const form = (data: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(data).toString(),
});

export const cookieOf = (res: Response) => res.headers.getSetCookie()[0]?.split(";")[0] ?? "";

/** A fixed server key for tests: 32 bytes, base64. */
export const TEST_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
export const PASSWORD = "correct horse battery";
const running: RunningApp[] = [];
/** Call from afterEach in every test file that uses setup(). */
export async function closeApps() {
  await Promise.all(running.splice(0).map((a) => a.close()));
}

/** Starts Garmr with one signed-in Admin. `clock` lets a test move time. */
export async function setup(clock = { now: Date.now() }) {
  const dbPath = join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db");
  const { db } = openDatabase(dbPath);
  const adminInvite = createAdmin(db, "admin@example.com", () => clock.now);
  const app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath, port: 0, baseUrl: "https://auth.example.com", now: () => clock.now });
  running.push(app);
  const url = app.url;
  await fetch(url + adminInvite, form({ password: PASSWORD }));
  const adminCookie = cookieOf(await fetch(`${url}/signin`, form({ email: "admin@example.com", password: PASSWORD })));
  return { url, adminCookie, clock, dbPath };
}

export const inviteLinkIn = (html: string) => /https:\/\/auth\.example\.com(\/invite\/[\w-]+)/.exec(html)?.[1] ?? "";

export async function createUser(url: string, cookie: string, email: string) {
  const res = await fetch(`${url}/admin/users`, { ...form({ email }), headers: { ...form({ email }).headers, cookie } });
  return { res, link: inviteLinkIn(await res.text()) };
}

export async function signedInUser(url: string, adminCookie: string, email: string) {
  const { link } = await createUser(url, adminCookie, email);
  await fetch(url + link, form({ password: PASSWORD }));
  return cookieOf(await fetch(`${url}/signin`, form({ email, password: PASSWORD })));
}

export async function registerClient(url: string, cookie: string, data: Record<string, string>) {
  const res = await fetch(`${url}/admin/clients`, { ...form(data), headers: { ...form(data).headers, cookie } });
  const html = await res.text();
  return { res, html, secret: /<code id="client-secret">([^<]+)<\/code>/.exec(html)?.[1] ?? "", clientId: /Client ID: <code>([^<]+)<\/code>/.exec(html)?.[1] ?? "" };
}

/** Sets which Client Apps (by row id) a User may open, as the Access form does. */
export const setAccess = (url: string, cookie: string, userId: number, clientIds: number[]) => {
  const body = new URLSearchParams(clientIds.map((id) => [`app_${id}`, "on"])).toString();
  return fetch(`${url}/admin/users/${userId}/access`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body,
  });
};


/** A minimal browser for OIDC tests: keeps cookies, follows redirects, and maps the public origin onto the test server. */
export class Browser {
  private jar = new Map<string, string>();
  constructor(private url: string, private publicOrigin = "https://auth.example.com") {}

  /** Same browser, same cookies, but the server was restarted on another port. */
  moveTo(url: string) {
    this.url = url;
  }

  async request(target: string, init: RequestInit = {}) {
    const local = target.startsWith(this.publicOrigin) ? this.url + target.slice(this.publicOrigin.length) : target.startsWith("/") ? this.url + target : target;
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(local, {
      ...init,
      redirect: "manual",
      headers: { "x-forwarded-proto": "https", "x-forwarded-host": new URL(this.publicOrigin).host, ...(cookie ? { cookie } : {}), ...(init.headers as object) },
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, ...value] = pair!.split("=");
      if (value.join("=") === "") this.jar.delete(name!.trim());
      else this.jar.set(name!.trim(), value.join("="));
    }
    return res;
  }

  /** Follows redirects until a non-redirect response, or a Location outside the public origin (returned as `left`). */
  async follow(target: string, init: RequestInit = {}) {
    for (let hops = 0; hops < 15; hops++) {
      let res = await this.request(target, init);
      // The provider sometimes answers with a page whose script submits a form at once; a real browser would.
      const auto = res.status === 200 ? autoSubmitForm(await res.clone().text()) : undefined;
      if (auto) {
        res = await this.request(auto.action, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(auto.fields).toString() });
      }
      const location = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || !location) return { res, left: undefined };
      const next = new URL(location, target.startsWith("/") ? this.publicOrigin : target).toString();
      if (!next.startsWith(this.publicOrigin)) return { res, left: next };
      target = next;
      init = {};
    }
    throw new Error("too many redirects");
  }
}

/** The form of a "Submitting Callback" page (what a browser's script would post), if this is one. */
function autoSubmitForm(html: string) {
  if (!html.includes("<title>Submitting Callback</title>")) return undefined;
  const action = /<form[^>]*action="([^"]+)"/.exec(html)?.[1];
  if (!action) return undefined;
  const fields = [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!] as [string, string]);
  return { action, fields };
}
