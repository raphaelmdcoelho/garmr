# 04: Sign-in protection and audit log

**What to build:** Failed sign-ins are rate-limited per User and per IP, and Admin actions are written to an audit log that an Admin can view.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Repeated failures are throttled per User and per IP
- [ ] Audit entries record who did what and when
- [ ] Create User and re-issue Invite are audited
- [ ] Audit log viewable by Admins only

## Notes

- Ticket 02 left `POST /signin` and `POST /invite/:token` unthrottled; each runs a 19 MiB argon2 hash. Rate-limit both.
- `create-admin` (CLI) writes no audit entry yet; audit it too.
