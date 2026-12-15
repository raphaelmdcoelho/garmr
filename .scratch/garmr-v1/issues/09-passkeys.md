# 09: Passkeys

**What to build:** A signed-in User registers a Passkey with SimpleWebAuthn and can then sign in with it instead of a password.

**Blocked by:** 02

**Status:** done

- [x] User can register and remove a Passkey
- [x] Passkey sign-in works end to end
- [x] Password sign-in still works

## Notes

- SimpleWebAuthn server 14 (`src/passkeys.ts`, routes in `src/passkey-routes.ts`) and the browser package, whose prebuilt script Garmr serves itself at `/assets/webauthn.js`.
- User-facing: `/account/passkeys` (list, add with a label, remove; linked from the Launcher) and a "Sign in with a passkey" button on `/signin`. API: `POST /account/passkeys/options`, `POST /account/passkeys`, `POST /account/passkeys/:id/delete`, `POST /signin/passkey/options`, `POST /signin/passkey` (JSON; `return_to` allowed as for the password form and answered as `{ ok, redirect }`).
- A Passkey is bound to the host of `GARMR_BASE_URL` (RP ID = hostname, origin = its origin). Changing the domain orphans every Passkey. Discoverable credentials with user verification required; attestation `none`; sign-in asks for no email.
- Challenges are single-use rows (`webauthn_challenges`), tied to their kind and (for registration) to the User, expiring after 5 minutes. A counter that goes backwards is refused. The response's user handle must match the credential's owner.
- Rate limits, separate from password sign-in so junk Passkey requests cannot lock anyone out of passwords: 20 failed Passkey sign-ins per IP per 15 minutes (a success gives its attempt back), and 60 sign-in option requests per IP per 15 minutes (each stores a challenge row).
- Credential reset: redeeming an Invite deletes the User's Passkeys together with the password change and the session reset (in `src/routes.ts`), as the spec says re-issuing an Invite resets credentials.
- Passkey changes are the User's own and are not written to the Admin audit log.
- Tests use a software authenticator (`test/virtual-authenticator.ts`: ES256, "none" attestation, a tiny CBOR encoder) against the real endpoints. NOT tested: the browser scripts and buttons (only that the pages carry them), a real device or browser, or other attestation formats and algorithms (RS256, EdDSA).
- `shortcut:` option requests are limited per IP but there is no global cap on live challenge rows, so a flood from many IPs still grows the table for 5 minutes (see `src/passkeys.ts`). `webauthn_challenges.expires_at` is indexed.
- Users who already had sessions or a password are unaffected; a User with no Passkey sees no change except the new button.
- Review (decided, not changed): re-issuing an Invite does not remove Passkeys until the Invite is redeemed. This matches how the old password behaves and is asserted by a test; an Admin who must cut a stolen device off at once has no separate "revoke" action yet. A counter that goes backwards (possible cloned authenticator) is refused but not logged, so an operator gets no signal. The user handle is the numeric User id: it is only returned to the holder of the credential, and the signature already ties the credential to its owner, so it is not used as an access check.
- Review (fixed): throttled the unauthenticated options endpoint and indexed `expires_at`; gave Passkey failures their own limiter (the shared IP budget let junk requests lock out password sign-in); a non-string `label` or a missing `response` is now a 400 instead of a 500.
