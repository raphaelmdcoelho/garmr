import { generateKeyPairSync } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { open, seal } from "./secret-box.js";
import { newToken } from "./tokens.js";

/** The install's ID Token signing key: generated on first start, then kept sealed in the database. */
export function loadSigningKeys(db: DatabaseSync, secretKey: Buffer) {
  const row = db.prepare("SELECT jwk_enc FROM oidc_keys ORDER BY id LIMIT 1").get() as { jwk_enc: string } | undefined;
  if (row) return { keys: [JSON.parse(open(secretKey, row.jwk_enc))] };

  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...privateKey.export({ format: "jwk" }), kid: newToken().slice(0, 16), alg: "RS256", use: "sig" };
  db.prepare("INSERT INTO oidc_keys (jwk_enc) VALUES (?)").run(seal(secretKey, JSON.stringify(jwk)));
  return { keys: [jwk] };
}
