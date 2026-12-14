# Garmr

A self-hosted single sign-on service for the owner's own apps deployed on a VPS. It authenticates people once and tells each app who they are and whether they may enter.

## Language

**Garmr**:
The identity provider itself: the app that authenticates Users and issues identity to Client Apps.
_Avoid_: SSO app, auth server, IdP

**Client App**:
An app owned by the operator that relies on Garmr to log its Users in. Registered once in Garmr.
_Avoid_: Service, application, relying party, site

**User**:
A person with an identity in Garmr, who can sign in once and reach every Client App they are allowed to.
_Avoid_: Account, member, customer

**Admin**:
A User who can register Client Apps and manage Users and access.
_Avoid_: Superuser, owner, root

**Invite**:
A single-use link an Admin sends to a newly created User so they can set their first credential.
_Avoid_: Activation link, signup link

**Access**:
The permission of a User to open a given Client App.
_Avoid_: Role, entitlement, grant

**Launcher**:
The page in Garmr that lists the Client Apps a User has Access to, as links.
_Avoid_: Dashboard, portal, app drawer

**Passkey**:
A WebAuthn credential a User registers in Garmr to sign in without a password.
_Avoid_: Security key, biometric login
