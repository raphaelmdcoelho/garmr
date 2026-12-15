import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.js";

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** Where Passkeys are valid: bound to the host Garmr is served on. */
export interface RelyingParty {
  id: string;
  origin: string;
}

export const relyingParty = (baseUrl: string): RelyingParty => {
  const url = new URL(baseUrl);
  return { id: url.hostname, origin: url.origin };
};

export interface PasskeyUser {
  id: number;
  email: string;
}

const saveChallenge = (db: DatabaseSync, challenge: string, kind: string, userId: number | null, now: Clock) => {
  db.prepare("DELETE FROM webauthn_challenges WHERE expires_at <= ?").run(now()); // tidy up unused ones
  db.prepare("INSERT INTO webauthn_challenges (challenge, kind, user_id, expires_at) VALUES (?, ?, ?, ?)").run(
    challenge,
    kind,
    userId,
    now() + CHALLENGE_TTL_MS,
  );
};

/** Uses up a challenge: true once, and only for the kind and User it was issued for, before it expires. */
const consumeChallenge = (db: DatabaseSync, challenge: string, kind: string, userId: number | null, now: Clock) =>
  db
    .prepare("DELETE FROM webauthn_challenges WHERE challenge = ? AND kind = ? AND user_id IS ? AND expires_at > ? RETURNING 1")
    .get(challenge, kind, userId, now()) !== undefined;

export interface PasskeyRow {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export const listPasskeys = (db: DatabaseSync, userId: number): PasskeyRow[] =>
  db
    .prepare("SELECT id, label, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at, id")
    .all(userId)
    .map((r) => ({ id: String(r.id), label: String(r.label), createdAt: Number(r.created_at), lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at) }));

/** Options for `navigator.credentials.create()`: a discoverable credential with user verification, one per device. */
export async function registrationOptions(db: DatabaseSync, rp: RelyingParty, user: PasskeyUser, now: Clock) {
  const options = await generateRegistrationOptions({
    rpName: "Garmr",
    rpID: rp.id,
    userName: user.email,
    userID: new TextEncoder().encode(String(user.id)),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: listPasskeys(db, user.id).map((p) => ({ id: p.id })),
  });
  saveChallenge(db, options.challenge, "register", user.id, now);
  return options;
}

/** Verifies a registration response and stores the Passkey. Returns false if it does not verify. */
export async function registerPasskey(db: DatabaseSync, rp: RelyingParty, user: PasskeyUser, response: RegistrationResponseJSON, label: string, now: Clock) {
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: (challenge) => consumeChallenge(db, challenge, "register", user.id, now),
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
  } catch {
    return false;
  }
  if (!verification.verified) return false;
  const { credential } = verification.registrationInfo;
  try {
    db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, transports, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      credential.id,
      user.id,
      credential.publicKey,
      credential.counter,
      JSON.stringify(credential.transports ?? []),
      label,
      now(),
    );
  } catch (err) {
    if (/UNIQUE/.test((err as Error).message)) return false; // this credential is already registered
    throw err;
  }
  return true;
}

// shortcut: sign-in options are limited per IP (60 per 15 minutes) but there is no global cap on live challenge rows, so a
// flood from many IPs still grows the table for 5 minutes; add a cap if Garmr is ever exposed beyond a handful of Users.
/** Options for `navigator.credentials.get()` with no email asked for: the browser offers the Passkeys it holds for Garmr. */
export async function authenticationOptions(db: DatabaseSync, rp: RelyingParty, now: Clock) {
  const options = await generateAuthenticationOptions({ rpID: rp.id, userVerification: "required" });
  saveChallenge(db, options.challenge, "signin", null, now);
  return options;
}

/** Verifies a sign-in response and returns the id of the User it belongs to, or undefined if it does not verify. */
export async function verifyPasskeySignIn(db: DatabaseSync, rp: RelyingParty, response: AuthenticationResponseJSON, now: Clock) {
  const row = db.prepare("SELECT user_id, public_key, counter, transports FROM passkeys WHERE id = ?").get(String(response?.id)) as
    | { user_id: number; public_key: Uint8Array; counter: number; transports: string | null }
    | undefined;
  if (!row) return undefined;
  const handle = response.response?.userHandle;
  if (handle !== undefined && Buffer.from(handle, "base64url").toString() !== String(row.user_id)) return undefined;
  try {
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: (challenge) => consumeChallenge(db, challenge, "signin", null, now),
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      credential: { id: response.id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: JSON.parse(row.transports ?? "[]") },
      requireUserVerification: true,
    });
    if (!verification.verified) return undefined;
    db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(verification.authenticationInfo.newCounter, now(), response.id);
    return row.user_id;
  } catch {
    return undefined;
  }
}

/** Removes one of a User's own Passkeys. Returns false if they have no such Passkey. */
export const removePasskey = (db: DatabaseSync, userId: number, id: string) =>
  db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
