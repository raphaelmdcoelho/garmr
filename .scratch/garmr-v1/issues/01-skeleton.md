# 01: Skeleton: Garmr boots behind HTTPS

**What to build:** A TypeScript/Node project with SQLite and migrations, a health endpoint, a Dockerfile and a Caddy config, so a container serves a page at `auth.<domain>` over automatic HTTPS.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Container starts and serves the health endpoint through Caddy
- [x] Migrations run on startup
- [x] One test runs in CI
- [x] Only free/open-source dependencies

## Notes

- Uses Node's built-in `node:sqlite` (Node 24+) instead of a native SQLite package: free, no native build.
- Docker and Caddy are verified by hand (`docker compose up`, `curl -k https://localhost/health`), not by automated tests.
