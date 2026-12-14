# 07: OIDC sign-in for a Client App

**What to build:** node-oidc-provider is mounted with discovery, authorization code with PKCE, and short-lived tokens (~15 min) carrying only id, email and name. A User with Access gets in; one without is refused.

**Blocked by:** 05, 06

**Status:** ready-for-agent

- [ ] Discovery document is served
- [ ] Code flow with PKCE works end to end against a sample Client App (automated test)
- [ ] User without Access is refused at authorization
- [ ] Tokens contain only id, email and name
