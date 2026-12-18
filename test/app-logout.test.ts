import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { closeApps, registerClient, setAccess, setup, signedInUser } from "./helpers.js";

afterEach(closeApps);

const servers: Server[] = [];
afterEach(() => Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r)))));

/** A stand-in Client App that records what Garmr sends to its logout URL. */
async function fakeApp(status = 204) {
  const calls: { auth?: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      calls.push({ auth: req.headers.authorization, body });
      res.writeHead(status).end();
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

async function world(logoutPath = "/auth/backchannel-logout", app?: { origin: string }) {
  const ctx = await setup();
  const origin = app?.origin ?? "http://127.0.0.1:1"; // nothing listens on port 1
  const reg = await registerClient(ctx.url, ctx.adminCookie, {
    name: "Notes",
    redirect_uris: `${origin}/auth/callback`,
    login_url: `${origin}/auth/login`,
    logout_url: `${origin}${logoutPath}`,
  });
  const aliceCookie = await signedInUser(ctx.url, ctx.adminCookie, "alice@example.com");
  await setAccess(ctx.url, ctx.adminCookie, 2, [1]);
  return { ...ctx, ...reg, aliceCookie, origin };
}

const signOut = (w: { url: string; aliceCookie: string }) => fetch(`${w.url}/signout`, { method: "POST", headers: { cookie: w.aliceCookie }, redirect: "manual" });

test("signing out tells each Client App which User left, authenticated with the app's own credentials", async () => {
  const app = await fakeApp();
  const w = await world("/auth/backchannel-logout", app);
  app.calls.length = 0; // setting Alice's password also sends a notice (a reset ends sessions); only sign-out is under test

  const out = await signOut(w);

  expect(out.status).toBe(303);
  expect(app.calls).toEqual([
    { auth: `Basic ${Buffer.from(`${w.clientId}:${w.secret}`).toString("base64")}`, body: "sub=2" },
  ]);
});

test("signing out still works when a Client App is down or refuses the notice", async () => {
  const down = await world();
  expect((await signOut(down)).status).toBe(303);
  expect((await fetch(`${down.url}/me`, { headers: { cookie: down.aliceCookie } })).status).toBe(401);

  const refusing = await fakeApp(500);
  const w = await world("/x", refusing);
  expect((await signOut(w)).status).toBe(303);
  expect((await fetch(`${w.url}/me`, { headers: { cookie: w.aliceCookie } })).status).toBe(401);
});

test("the Launcher opens an app through its login URL, so Garmr decides who is signed in there", async () => {
  const w = await world();

  const page = await (await fetch(`${w.url}/`, { headers: { cookie: w.aliceCookie } })).text();

  expect(page).toContain(`<a href="${w.origin}/auth/login">Notes</a>`);
});

test("login and logout URLs must belong to the app's own origin", async () => {
  const { url, adminCookie } = await setup();
  for (const extra of [{ login_url: "https://evil.example.net/login" }, { logout_url: "https://evil.example.net/out" }, { logout_url: "not a url" }] as Record<string, string>[]) {
    const { res } = await registerClient(url, adminCookie, { name: "Bad", redirect_uris: "https://notes.example.com/cb", ...extra });
    expect(res.status).toBe(400);
  }
});

test("leaving one app ends the Garmr session and lands on sign-in, without telling any app", async () => {
  const app = await fakeApp();
  const w = await world("/auth/backchannel-logout", app);
  app.calls.length = 0;

  const out = await fetch(`${w.url}/logout`, { headers: { cookie: w.aliceCookie }, redirect: "manual" });

  expect(out.status).toBe(303);
  expect(out.headers.get("location")).toBe("/signin");
  expect((await fetch(`${w.url}/me`, { headers: { cookie: w.aliceCookie } })).status).toBe(401);
  expect(app.calls).toEqual([]);
});
