# 08: Launcher

**What to build:** After sign-in, a User sees a page listing only the Client Apps they have Access to, as links.

**Blocked by:** 06

**Status:** done

- [x] Lists exactly the Client Apps the User has Access to
- [x] Empty state when the User has none
- [x] Unauthenticated visitors are sent to sign in

## Notes

- `GET /` is the Launcher (`src/launcher.ts`): the signed-in User's Client Apps (via `accessFor`), read live and served `no-store`. Each link goes to the origin of the app's first redirect URL (e.g. `https://notes.example.com/`), since Client Apps have no home URL field. Add one if an app needs a different landing page.
- Not signed in: 303 to `/signin?return_to=%2F`. The sign-in page now always carries a `return_to` (default `/`), so a person in a browser lands on the Launcher after signing in. `return_to` accepts only `/` and `/interaction/<id>`; sign-ins without it still answer JSON, as before.
- `escapeHtml` moved to `src/html.ts`.
- Not tested: the page in a browser (tests read status codes and HTML text).
- Apps without a usable secret (see ticket 07) are not listed.
