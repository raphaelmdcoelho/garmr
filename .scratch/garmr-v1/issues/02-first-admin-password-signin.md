# 02: First Admin and password sign-in

**What to build:** `garmr create-admin <email>` prints an Invite link; opening it lets the Admin set a password, then sign in and out with an argon2 hash and a session cookie.

**Blocked by:** 01

**Status:** done

- [x] No default password and no open setup page
- [x] Invite is single-use
- [x] Admin can sign in and sign out
- [x] Wrong password is refused

## Notes

- Run on the server: `docker compose exec garmr node dist/cli.js create-admin <email>` (prints the Invite link; `GARMR_BASE_URL` comes from `GARMR_DOMAIN`).
- Password hashing is Node's built-in `crypto.argon2` (argon2id, 19 MiB, 2 passes). Minimum password length 12.
- Invites are valid 7 days (assumption; the spec sets none). Sessions last 8 hours; only SHA-256 hashes of Invite and session tokens are stored.
- Added a bare `GET /signin` HTML form so a person can sign in from a browser. It is not covered by tests.
- CLI and Docker/Caddy path verified by hand, not by automated tests.
