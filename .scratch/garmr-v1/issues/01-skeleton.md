# 01: Skeleton: Garmr boots behind HTTPS

**What to build:** A TypeScript/Node project with SQLite and migrations, a health endpoint, a Dockerfile and a Caddy config, so a container serves a page at `auth.<domain>` over automatic HTTPS.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Container starts and serves the health endpoint through Caddy
- [ ] Migrations run on startup
- [ ] One test runs in CI
- [ ] Only free/open-source dependencies
