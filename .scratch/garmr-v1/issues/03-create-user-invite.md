# 03: Admin creates a User and issues an Invite

**What to build:** An Admin screen to create a User, producing a single-use Invite link to copy and deliver by hand. The User redeems it and sets a password. An Admin can re-issue an Invite to reset credentials.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Garmr sends no email
- [ ] Redeemed, expired or replaced Invites stop working
- [ ] Re-issuing an Invite resets the User's credentials
- [ ] Only Admins can create Users

## Notes

- Redeeming a re-issued Invite for a User who already has a password must replace the old password and delete that User's existing sessions. Ticket 02's redemption only sets the password and ends no sessions.
- Reuse `currentUser` (`src/session.ts`) to identify the signed-in Admin, and the `createAdmin` Invite logic in `src/admin.ts` (the Invite link format is built there and in `routes.ts`).
