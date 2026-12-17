import { afterEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp, type RunningApp } from "../src/app.js";
import { TEST_SECRET_KEY } from "./helpers.js";

let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const start = async () => (app = await startApp({ secretKey: TEST_SECRET_KEY, dbPath: join(mkdtempSync(join(tmpdir(), "garmr-")), "garmr.db"), port: 0 }));

test("the sign-in page links the grass-ds stylesheet, which serves tokens, fonts and components", async () => {
  const { url } = await start();
  expect(await (await fetch(`${url}/signin`)).text()).toContain('href="/assets/grass.css"');

  const css = await fetch(`${url}/assets/grass.css`);
  expect(css.headers.get("content-type")).toContain("text/css");
  const text = await css.text();
  expect(text).toContain("--gr-"); // tokens
  expect(text).toContain(".gr-button"); // components
  expect(text).not.toContain("url('./fonts/"); // font URLs rewritten to where Garmr serves them
});

test("only the font files grass-ds ships are served", async () => {
  const { url } = await start();
  const font = await fetch(`${url}/assets/fonts/figtree-latin-wght-normal.woff2`);
  expect(font.status).toBe(200);
  expect(font.headers.get("content-type")).toBe("font/woff2");
  expect((await fetch(`${url}/assets/fonts/..%2Fpackage.json`)).status).toBe(404);
  expect((await fetch(`${url}/assets/fonts/nope.woff2`)).status).toBe(404);
});
