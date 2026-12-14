# Build our own identity provider instead of adopting one

Garmr is built in-house, on top of a certified OIDC library (`node-oidc-provider`), rather than deploying Authentik, Keycloak, Zitadel or Pocket ID. The goal is control and learning for a small set of the operator's own apps; the protocol layer is still delegated to the library, and only free/open-source technology is used.

## Consequences

If Garmr becomes a maintenance burden, switching to an off-the-shelf provider is feasible because Client Apps speak standard OIDC.
