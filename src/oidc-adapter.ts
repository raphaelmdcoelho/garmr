import type { DatabaseSync } from "node:sqlite";
import type { Adapter, AdapterPayload } from "oidc-provider";
import { open } from "./secret-box.js";

/**
 * Storage for node-oidc-provider. `Client` records come from the Client Apps an Admin registered.
 * shortcut: every other model (grants, sessions, codes, tokens) is kept in memory, so a restart signs everyone
 * out and drops in-flight logins; move them into SQLite before running this for real.
 */
export function createAdapter(db: DatabaseSync, secretKey: Buffer): new (name: string) => Adapter {
  const memory = new Map<string, Map<string, AdapterPayload>>();

  return class GarmrAdapter implements Adapter {
    private store: Map<string, AdapterPayload>;
    constructor(private name: string) {
      this.store = memory.get(name) ?? memory.set(name, new Map()).get(name)!;
    }
    async find(id: string) {
      if (this.name !== "Client") return this.store.get(id);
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
    async upsert(id: string, payload: AdapterPayload) {
      this.store.set(id, payload);
    }
    async findByUid(uid: string) {
      return [...this.store.values()].find((p) => p.uid === uid);
    }
    async findByUserCode(userCode: string) {
      return [...this.store.values()].find((p) => p.userCode === userCode);
    }
    async consume(id: string) {
      const p = this.store.get(id);
      if (p) p.consumed = Math.floor(Date.now() / 1000);
    }
    async destroy(id: string) {
      this.store.delete(id);
    }
    async revokeByGrantId(grantId: string) {
      for (const [id, p] of this.store) if (p.grantId === grantId) this.store.delete(id);
    }
  };
}
