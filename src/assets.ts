import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";

const require = createRequire(import.meta.url);
const read = (spec: string) => readFileSync(require.resolve(spec), "utf8");
const fontsDir = join(dirname(require.resolve("@grass-ds/css/fonts.css")), "fonts");
const fontFiles = new Set(readdirSync(fontsDir).filter((f) => f.endsWith(".woff2")));

const logo = readFileSync(fileURLToPath(new URL("./static/garmr-logo.png", import.meta.url)));

// Tokens, then fonts, then the style layer, in the order grass-ds asks for; one file so a page loads one stylesheet.
const stylesheet = [read("@grass-ds/tokens/tokens.css"), read("@grass-ds/css/fonts.css").replaceAll("url('./fonts/", "url('/assets/fonts/"), read("@grass-ds/css/grass.css")].join("\n");

/** The grass-ds design system: its CSS (and the Figtree font files it names) served from the installed packages. */
export function registerAssets(server: FastifyInstance) {
  const cache = "public, max-age=3600";
  server.get("/assets/grass.css", async (_req, reply) => reply.type("text/css").header("cache-control", cache).send(stylesheet));
  server.get("/assets/garmr-logo.png", async (_req, reply) => reply.type("image/png").header("cache-control", cache).send(logo));
  server.get<{ Params: { file: string } }>("/assets/fonts/:file", async (req, reply) =>
    fontFiles.has(req.params.file)
      ? reply.type("font/woff2").header("cache-control", "public, max-age=31536000, immutable").send(readFileSync(join(fontsDir, basename(req.params.file))))
      : reply.code(404).send("Not found"),
  );
}
