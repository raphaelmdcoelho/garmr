# 05: Register a Client App

**What to build:** An Admin screen to register a Client App (name, redirect URLs). A client secret is generated, shown once and stored hashed. Registration is audited.

**Blocked by:** 02

**Status:** done

- [x] Secret shown only at creation and stored hashed
- [x] Redirect URLs are validated
- [x] Admin can edit and delete a Client App
- [x] Registration is audited

## Notes

- Admin screens: `GET/POST /admin/clients`, `POST /admin/clients/:id` (edit), `POST /admin/clients/:id/delete`. Audited as `client.create`, `client.update`, `client.delete` in the same transaction (`src/clients.ts`).
- Client ID and secret are each 32 random bytes (`newToken`); the secret is stored as a SHA-256 hash (`hashToken`), shown once on the registration page, and cannot be rotated: delete and re-register.
- Redirect URLs must be absolute `https:` (or `http:` on `localhost`/`127.0.0.1`) with no fragment. The spec's same-parent-domain rule is not enforced yet.
- Redirect URLs are stored as a JSON array in `client_apps.redirect_uris`; ticket 07 should match them exactly.
