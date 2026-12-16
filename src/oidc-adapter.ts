import type { DatabaseSync } from "node:sqlite";
import type { Adapter, AdapterPayload } from "oidc-provider";
import { createHash } from "node:crypto";
import { open, seal } from "./secret-box.js";

/**
 * Storage for node-oidc-provider. `Client` records come from the Client Apps an Admin registered; every other model
 * (sessions, grants, codes, tokens) lives in `oidc_state`, payload sealed with the server key, so a restart keeps

 * everyone signed in. Row ids are hashed, since a code or token is its own id. Expired rows are ignored on read and deleted on every write.
 */
/** Models whose entries are issued under a Grant. */
const GRANTABLE = ["AccessToken", "AuthorizationCode", "RefreshToken", "DeviceCode", "BackchannelAuthenticationRequest"];

export function createAdapter(db: DatabaseSync, secretKey: Buffer): new (name: string) => Adapter {
  const unseal = (row: { payload_enc: string } | undefined) =>
    row ? (JSON.parse(open(secretKey, row.payload_enc)) as AdapterPayload) : undefined;
  const key = (id: string) => createHash("sha256").update(id).digest("hex");
  const alive = "(expires_at IS NULL OR expires_at > ?)";

  return class GarmrAdapter implements Adapter {
    constructor(private name: string) {}
    async find(id: string) {
      if (this.name !== "Client") {
        return unseal(db.prepare(`SELECT payload_enc FROM oidc_state WHERE model = ? AND id = ? AND ${alive}`).get(this.name, key(id), Date.now()) as never);
      }
      const row = db.prepare("SELECT client_id, secret_enc, redirect_uris FROM client_apps WHERE client_id = ?").get(id) as
        | { client_id: string; secret_enc: string | null; redirect_uris: string }
        | undefined;
      // Apps registered before secrets were encrypted have no secret and cannot be used until re-registered.
      if (!row?.secret_enc) return undefined;
      return {
        client_id: row.client_id,
        client_secret: open(secretKey, row.secret_enc),
        redirect_uris: JSON.parse(row.redirect_uris),
        grant_types: ["authorization_code"],
        response_types: ["code" as const],
        token_endpoint_auth_method: "client_secret_basic" as const,
      };
    }
    async upsert(id: string, payload: AdapterPayload, expiresIn?: number) {
      db.prepare("DELETE FROM oidc_state WHERE expires_at <= ?").run(Date.now()); // keeps the table bounded
      db.prepare(
        "INSERT OR REPLACE INTO oidc_state (model, id, payload_enc, uid, user_code, grant_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(
        this.name,
        key(id),
        seal(secretKey, JSON.stringify(payload)),
        payload.uid ?? null,
        payload.userCode ?? null,
        payload.grantId ?? null,
        expiresIn === undefined ? null : Date.now() + expiresIn * 1000,
      );
    }
    async findByUid(uid: string) {
      return unseal(db.prepare(`SELECT payload_enc FROM oidc_state WHERE model = ? AND uid = ? AND ${alive}`).get(this.name, uid, Date.now()) as never);
    }
    async findByUserCode(userCode: string) {
      return unseal(db.prepare(`SELECT payload_enc FROM oidc_state WHERE model = ? AND user_code = ? AND ${alive}`).get(this.name, userCode, Date.now()) as never);
    }
    async consume(id: string) {
      const row = db.prepare(`SELECT payload_enc FROM oidc_state WHERE model = ? AND id = ? AND ${alive}`).get(this.name, key(id), Date.now()) as never;
      const payload = unseal(row);
      if (!payload) return;
      payload.consumed = Math.floor(Date.now() / 1000);
      db.prepare("UPDATE oidc_state SET payload_enc = ? WHERE model = ? AND id = ?").run(seal(secretKey, JSON.stringify(payload)), this.name, key(id));
    }
    async destroy(id: string) {
      db.prepare("DELETE FROM oidc_state WHERE model = ? AND id = ?").run(this.name, key(id));
    }
    async revokeByGrantId(grantId: string) {
      // Only what was issued under the grant: an Interaction or Session may carry the id too and must outlive it.
      db.prepare(`DELETE FROM oidc_state WHERE grant_id = ? AND model IN (${GRANTABLE.map(() => "?").join(",")})`).run(grantId, ...GRANTABLE);
    }
  };
}
