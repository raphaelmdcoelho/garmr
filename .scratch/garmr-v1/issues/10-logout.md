# 10: Logout

**What to build:** Logging out ends the Garmr session; the next authorization request asks for sign-in again. Client Apps keep their own sessions until their tokens expire.

**Blocked by:** 07

**Status:** done

- [x] Garmr session is ended
- [x] Next authorization request requires sign-in
- [x] No single or back-channel logout

## Notes

- Garmr's session is the source of truth for the provider: a login-prompt check (`garmr_session` in `src/oidc.ts`) sends every authorization through sign-in unless the request carries a live Garmr session for the same User the provider remembers. So signing out, an expired Garmr session (8 hours) or a different User signing in all force a fresh login, even though the provider's own session lasts 14 days. The provider's session is not destroyed; it just stops counting.
- `POST /signout` now answers 303 to `/signin` (it used to answer JSON). The Launcher has a Sign out button.
- When a different User signs in over a remembered one, the library auto-posts to its own `end_session_confirm` route to end the old provider session. That route belongs to its RP-initiated logout feature, so that feature stays enabled (turning it off breaks account switching). A Client App could send a browser to `/oidc/session/end` to end the provider session; this does not end the Garmr session and the next authorization signs in silently while the Garmr session lives. Front-channel and back-channel logout are not offered (tested).
- `currentUser` and the session helpers now accept anything with request headers (the provider hands over a raw Node request).
- Test helpers: `test/oidc-helpers.ts` (shared OIDC flow), and the test `Browser` submits "Submitting Callback" forms as a real browser's script would.
- Not tested: a real browser's cookies (the test browser ignores cookie attributes such as `Secure` and `Path`).
