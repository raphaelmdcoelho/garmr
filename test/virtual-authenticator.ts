import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";

/** The little CBOR WebAuthn needs: unsigned and negative integers, byte and text strings, and maps. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  const head = (major: number, n: number) =>
    n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v as Buffer)])]);
}

const b64 = (b: Buffer) => b.toString("base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();
const u32 = (n: number) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

const UP = 0x01, UV = 0x04, AT = 0x40;

/**
 * A software authenticator for tests: makes the same registration and sign-in responses a browser would send
 * (ES256, "none" attestation), so the server's verification runs for real. It is not a real device or browser.
 */
export class VirtualAuthenticator {
  readonly credentialId = randomBytes(16);
  private keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  counter = 0;
  userHandle?: string;

  constructor(private origin = "https://auth.example.com", private rpId = "auth.example.com") {}

  private clientData(type: string, challenge: string, origin = this.origin) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  /** The response `navigator.credentials.create()` would give for these registration options. */
  create(options: { challenge: string; user: { id: string } }, { origin = this.origin, userVerified = true } = {}) {
    this.userHandle = options.user.id;
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    const coseKey = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
    const authData = Buffer.concat([
      sha256(this.rpId),
      Buffer.from([UP | AT | (userVerified ? UV : 0)]),
      u32(this.counter),
      Buffer.alloc(16), // aaguid
      Buffer.from([this.credentialId.length >> 8, this.credentialId.length & 255]),
      this.credentialId,
      coseKey,
    ]);
    const attestationObject = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: b64(this.credentialId),
      rawId: b64(this.credentialId),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.clientData("webauthn.create", options.challenge, origin)),
        attestationObject: b64(attestationObject),
        transports: ["internal"],
      },
    };
  }

  /** The response `navigator.credentials.get()` would give for these sign-in options. */
  get(options: { challenge: string }, { origin = this.origin, counter = ++this.counter, signWith = this.keys.privateKey as KeyObject, userVerified = true } = {}) {
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([UP | (userVerified ? UV : 0)]), u32(counter)]);
    const clientDataJSON = this.clientData("webauthn.get", options.challenge, origin);
    const signature = createSign("sha256").update(Buffer.concat([authData, sha256(clientDataJSON)])).sign(signWith);
    return {
      id: b64(this.credentialId),
      rawId: b64(this.credentialId),
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authData), signature: b64(signature), userHandle: this.userHandle },
    };
  }

  /** A key that is not this authenticator's, for forging a signature. */
  static strangerKey() {
    return generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  }
}
