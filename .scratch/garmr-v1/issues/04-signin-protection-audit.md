# 04: Sign-in protection and audit log

**What to build:** Failed sign-ins are rate-limited per User and per IP, and Admin actions are written to an audit log that an Admin can view.

**Blocked by:** 02

**Status:** done

- [x] Repeated failures are throttled per User and per IP
- [x] Audit entries record who did what and when
- [x] Create User and re-issue Invite are audited
- [x] Audit log viewable by Admins only

## Notes

- Ticket 02 left `POST /signin` and `POST /invite/:token` unthrottled; each runs a 19 MiB argon2 hash. Rate-limit both.
- `create-admin` (CLI) writes no audit entry yet; audit it too.
- Done: limits are 5 failures per email and 20 per IP per 15 min (`src/rate-limit.ts`), on `POST /signin`; bad or expired Invite tokens count 20 per IP per 15 min on `/invite/*`. Over the limit gives 429 with `Retry-After`. Attempts are counted before the argon2 check, so parallel bursts can't beat the limit; a success clears that email's count and gives back the IP's attempt. Valid Invite tokens are never throttled, only bad ones.
- Counters are in memory (reset on restart) and capped at 10,000 keys per limiter; see the `shortcut:` comments in `src/rate-limit.ts`, `src/routes.ts` and `src/main.ts`. The limiter's capping and sweeping has no test of its own.
- Anyone can lock a real User out for 15 minutes by failing sign-ins for their email; accepted for a handful of Users.
- Client IP: `main.ts` trusts one proxy hop (Caddy sets `X-Forwarded-For` itself). Do not expose Garmr directly without turning `trustProxy` off.
- Audit: `audit_log` table, written by the domain functions (`createUser`, `reissueInvite`) in the same transaction as the action (`user.create`, `invite.reissue`, `admin.create` from the CLI as actor `cli`). Admins view it at `GET /admin/audit`. Failed sign-ins and refused actions are not audited.
- Docker/Caddy path and the CLI entry verified by hand.
