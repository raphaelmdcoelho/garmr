# Garmr v1 spec

Self-hosted SSO for the operator's own apps on a VPS. Vocabulary: see `GLOSSARY.md`. Decision record: `docs/adr/0001-build-own-identity-provider.md`.

## Stack (free/open-source only)

TypeScript on Node; SQLite; `node-oidc-provider` for OIDC; SimpleWebAuthn for Passkeys; argon2 for password hashing; one Docker container behind Caddy (automatic HTTPS). Garmr at `auth.<parent-domain>`; all Client Apps under the same parent domain.

## Users and onboarding

- Only an Admin creates Users. No self-registration, no Access Requests, no social login.
- Creating a User produces an Invite (single-use link). Garmr sends no email; the Admin copies the link and delivers it.
- Recovery = Admin re-issues an Invite, which resets credentials.
- First Admin: CLI `garmr create-admin <email>` prints an Invite link. No default password, no open setup page.

## Authentication

Password (primary), optional Passkey. TOTP deferred. Failed sign-ins are rate-limited per User and per IP.

## Authorization

Access is a per-User, per-Client App allow-list. Client Apps receive identity only (id, email, name). No groups or roles in v1.

## OIDC provider

- Authorization code flow with PKCE. Short token lifetimes (~15 min).
- Logout ends only the Garmr session; no single/back-channel logout in v1.
- Users without Access to an app are refused at authorization.

## Client App registration

Admin screen: name, redirect URLs, generated client secret (shown once, stored hashed).

## Launcher

After sign-in, a page listing the Client Apps the User has Access to, as links.

## Operations

Admin actions are written to an audit log. SQLite file backed up nightly to a location the operator controls.

## Out of scope for v1

Social login, Access Requests, TOTP, groups/roles, single logout, email sending, forward-auth, multiple parent domains, deployment management.
