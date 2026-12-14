# 03: Admin creates a User and issues an Invite

**What to build:** An Admin screen to create a User, producing a single-use Invite link to copy and deliver by hand. The User redeems it and sets a password. An Admin can re-issue an Invite to reset credentials.

**Blocked by:** 02

**Status:** done

- [x] Garmr sends no email
- [x] Redeemed, expired or replaced Invites stop working
- [x] Re-issuing an Invite resets the User's credentials
- [x] Only Admins can create Users

## Notes

- Redeeming a re-issued Invite for a User who already has a password must replace the old password and delete that User's existing sessions. Ticket 02's redemption only sets the password and ends no sessions.
- Reuse `currentUser` (`src/session.ts`) to identify the signed-in Admin, and the `createAdmin` Invite logic in `src/admin.ts` (the Invite link format is built there and in `routes.ts`).
- Done: screens are `GET /admin/users` (list + create form), `POST /admin/users`, `POST /admin/users/:id/invite`. New Users are plain Users; only the CLI creates Admins.
- Re-issuing deletes the User's unused Invites. The old password and sessions stay valid until the new Invite is redeemed; redemption then sets the new password and deletes all that User's sessions.
- Time is injectable (`startApp({ now })`) so tests can check the 7-day expiry. `baseUrl` (from `GARMR_BASE_URL`) builds the displayed Invite links.
- Garmr sends no email: no mail code or dependency was added.
- Admin routes share one `preHandler` (401/403, same-origin check on POST) and are served `no-store`. `main.ts` refuses to start in production without `GARMR_BASE_URL`.
- Re-issue leaves the old password and sessions valid until the new Invite is redeemed (deliberate; a lost link must not lock someone out).
- Not audited yet (ticket 04). Docker/Caddy path checked by hand.
