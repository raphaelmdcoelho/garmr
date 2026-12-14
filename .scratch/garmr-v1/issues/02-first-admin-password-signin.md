# 02: First Admin and password sign-in

**What to build:** `garmr create-admin <email>` prints an Invite link; opening it lets the Admin set a password, then sign in and out with an argon2 hash and a session cookie.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] No default password and no open setup page
- [ ] Invite is single-use
- [ ] Admin can sign in and sign out
- [ ] Wrong password is refused
