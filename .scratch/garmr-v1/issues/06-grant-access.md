# 06: Grant and revoke Access

**What to build:** An Admin can allow or deny each User for each Client App (a per-User allow-list). Changes are audited.

**Blocked by:** 03, 05

**Status:** done

- [x] Default is no Access
- [x] Granting and revoking takes effect immediately
- [x] Changes are audited

## Notes

- `hasAccess(db, userId, clientAppId)` in `src/access.ts` is the call for tickets 07 (refuse at authorization) and 08 (Launcher). It reads live, so changes apply on the next call. `accessFor(db, userId)` returns the allowed app ids.
- Admin screen `GET /admin/access`: one form per User with a checkbox per Client App, posted to `POST /admin/users/:id/access` (fields `app_<id>`). Saving replaces the User's set; unknown app ids are ignored; unknown User is 404.
- Audited as `access.grant` / `access.revoke` (target `email → app name`), one entry per real change, in the same transaction. Saving without changes writes nothing.
- Deleting a Client App or a User cascades to its grants (`0005_access.sql`). Admins get no automatic Access.
- Checkbox fields are named `app_<id>` because the shared form parser keeps only the last value of a repeated key.
