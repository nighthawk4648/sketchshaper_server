# Image Search Limits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Only signed-in accounts can search by image, with a per-plan limit the API enforces.

**Architecture:** The API checks the login cookie and the plan before reading the upload, counts successful searches in a new `ImageSearchUse` table over a rolling window, and records one row per successful search. The website's photo search stops going through its own `/api/assets/search-image` route and posts straight to the API with credentials, like sign-in and checkout already do.

**Tech Stack:** Backend: Express, Prisma (MySQL), node:test. Website: Next.js (React), node:test.

**Spec:** `docs/superpowers/specs/2026-12-16-image-search-limits-design.md` (backend repo)

## Global Constraints

- Limits: free account 10 per 7 days; `early_access` 10 per 24 h; `pro` 30 per 24 h; `sponsor` unlimited. Windows are rolling.
- The plan is `proStatus(siteUserId).plan` (`src/modules/pro/pro.service.mjs`): highest of manual, Patreon, Polar; `null` (none or blocked) = free.
- Copy, exact: signed out `Sign in to search by image.`; over the limit `You've reached your image search limit for now. Try again later, or upgrade for more.` No number ever reaches the user.
- Only a search that answers 200 counts. Each select-area search is one search.
- Text search (`/catalog`, `/search/suggest`) is untouched.
- Repos: backend `/home/s20n01_fedora/Documents/nighthawk-server-mysql_version` on local branch `image-search-limits`; website `/home/s20n01_fedora/Documents/nighthawkk-noyon` on a new local branch `image-search-limits` made from `new-design` (it carries the uncommitted pricing-card wording; leave those changes as they are). Follow `.agents/rules/ponytail.md`: lean diffs, short comments. Helpers never commit, push or deploy; Opus commits after review.

## Review Focus

1. A signed-out request carrying a 5 MB photo: must get 401 without the API reading the body (the check sits before `express.raw`). Test in Task 2.
2. A failed search (unreadable image, embedder down/busy 503) must not use up a search. Test in Task 2.
3. A blocked account (`access: "blocked"`) gets the free limit, not an error. Test in Task 1.
4. A Sponsor with many rows in the window is never refused. Test in Task 1.
5. The visitor drops a photo while the website is still loading who is signed in: the API's 401 must show the sign-in prompt, not "Photo search failed". Test in Task 4 (pure helper).

---

### Task 1: Backend: limits, usage table, counting

**Files:**
- Modify: `prisma/schema.prisma` (new model + `image_search_uses ImageSearchUse[]` on `SiteUser`)
- Create: `prisma/migrations/20261216120000_add_image_search_uses/migration.sql` (via `npx prisma migrate dev --name add_image_search_uses`, then rename the folder to this timestamp if needed)
- Modify: `src/modules/search/search.config.mjs`
- Create: `src/modules/search/image.quota.mjs`
- Test: `src/modules/search/image.quota.test.mjs` (add to the `test` script in `package.json`)

**Interfaces:**
- Produces:
  - `model ImageSearchUse { id Int @id @default(autoincrement()); site_user_id Int; created_at DateTime @default(now()); site_user SiteUser @relation(fields: [site_user_id], references: [id], onDelete: Cascade); @@index([site_user_id, created_at]) }`
  - `IMAGE_SEARCH_LIMITS` in search.config.mjs: `{ free: { max: 10, windowMs: 7 * DAY }, early_access: { max: 10, windowMs: DAY }, pro: { max: 30, windowMs: DAY }, sponsor: null }` with `DAY = 24 * 60 * 60 * 1000`.
  - `limitFor(plan: string|null) -> { max, windowMs } | null`: unknown or null plan → `free`; `sponsor` → null (no limit).
  - `async hasSearchLeft(siteUserId: number, plan: string|null, now = new Date()) -> boolean`: true when no limit, else count of the user's rows with `created_at > now - windowMs` is below `max`.
  - `async recordSearch(siteUserId: number, now = new Date()) -> void`: creates a row at `now`, then deletes this user's rows older than 7 days.

- [ ] **Step 1: Write the failing tests** in `image.quota.test.mjs`:
  - `limitFor` pure: `limitFor(null)` and `limitFor("blocked-anything")` equal the free limit `{ max: 10, windowMs: 604800000 }`; `limitFor("early_access").max === 10` with `windowMs 86400000`; `limitFor("pro").max === 30`; `limitFor("sponsor") === null`.
  - DB (create a throwaway `SiteUser`, delete it in `after`): 9 rows in the last 7 days → `hasSearchLeft(id, null)` true; 10 → false; 10 rows all 8 days old → true.
  - `pro`: 29 rows in the last 24 h → true, 30 → false; 30 rows 25 h old → true.
  - `sponsor` with 500 rows → true.
  - `recordSearch` deletes the user's 8-day-old rows and keeps a 6-day-old one.
  - Blocked: a user with `access: "blocked"` → `proStatus(id).plan` is null → `hasSearchLeft(id, (await proStatus(id)).plan)` with 9 rows is true (gets free, no error).
- [ ] **Step 2:** `node --test src/modules/search/image.quota.test.mjs` → FAIL (module missing).
- [ ] **Step 3:** Add the schema model, run the migration locally, add `IMAGE_SEARCH_LIMITS`, write `image.quota.mjs`.
- [ ] **Step 4:** Same command → PASS; `npm test` → all pass.

### Task 2: Backend: route gate and counting only successes

**Files:**
- Modify: `src/routes/api/search.route.mjs`, `src/modules/search/search.controller.mjs`
- Test: `src/modules/search/search.routes.test.mjs` (extend)

**Interfaces:**
- Consumes: `hasSearchLeft`, `recordSearch` (Task 1); `findSession`, `readCookie`, `SITE_COOKIE` (`src/utils/session.mjs`); `proStatus` (`src/modules/pro/pro.service.mjs`).
- Produces: `searchController.imageGate` (middleware) that sets `req.siteUserId`. API answers: 401 `{ status: "error", message: "Sign in to search by image." }`, 429 `{ status: "error", message: "You've reached your image search limit for now. Try again later, or upgrade for more." }` (same JSON shape as the controller's existing `fail`).

- [ ] **Step 1: Write the failing tests** (sign a test user in with `createSession({ kind: "website", siteUserId, ttlMs })` and send `Cookie: ss_site=<token>`):
  - No cookie, 5 MB PNG body → 401 with the exact sign-in message.
  - Signed in free user with 10 rows in the last 7 days → 429 with the exact limit message; no new row.
  - Signed in user, a non-image body → 400 as today, and the row count is unchanged (a failed search uses nothing).
  - When the embedder is down (existing fallback tests show how it fails as 503): row count unchanged.
  - A successful search (where the existing tests already get a 200) adds exactly one row.
- [ ] **Step 2:** `node --test src/modules/search/search.routes.test.mjs` → the new tests FAIL.
- [ ] **Step 3:** Route order: `requireTrustedOrigin, searchController.imageGate, express.raw(...), searchController.image`. `imageGate`: no live website session → 401; `hasSearchLeft(userId, (await proStatus(userId)).plan)` false → 429; else `req.siteUserId = userId; next()`. In `image`, after the 200 answer, call `recordSearch(req.siteUserId)` next to `recordPhotoSearch`, catching and logging its error so it never breaks the answer. Update the route comment: the limit is per account now.
- [ ] **Step 4:** Same command → PASS; `npm test` → all pass.

### Task 3: Website: photo search calls the API directly

**Files:**
- Create: `src/utils/catalogCard.js` (move `toCatalogCard` and `toPhotoMatch` here unchanged; it imports only `buildAssetPath` and `texturePath`)
- Modify: `src/utils/catalogSearch.js` (import from `catalogCard.js` and re-export both, so current importers and tests keep working)
- Modify: `src/utils/authApi.js`, `src/components/Shared/Navbar/PhotoSearch.jsx`
- Delete: `src/app/api/assets/search-image/route.js`

**Interfaces:**
- Produces: `searchImage(blob: Blob, { area: boolean, signal: AbortSignal }) -> Promise<{ ok, status, message, data }>` in `authApi.js`. POSTs to `${API_BASE_URL}/search/image` (+ `?area=1` when `area`) with `credentials: "include"`, `Content-Type: blob.type`, `cache: "no-store"`. On 200 `data = { result: result.map(toPhotoMatch), notInCatalog? }` (keep `notInCatalog` only when a non-empty string, as the deleted route did). Network failure → `{ ok: false, status: 0 }`; an abort rethrows so PhotoSearch's abort handling still works.

- [ ] **Step 1:** Move the two functions; `npm test` → existing `catalogSearch.test.mjs` still passes.
- [ ] **Step 2:** Add `searchImage`; switch PhotoSearch's `fetch` to it; show `message` from the API on 400/413/429/503, else the existing `SEARCH_FAILED`. Delete the route file.
- [ ] **Step 3:** `npm test` and `npm run lint` → pass; `grep -rn "search-image" src` → nothing.

### Task 4: Website: signed-out visitors get the sign-in prompt

**Files:**
- Modify: `src/components/Shared/Navbar/SearchModal.jsx`, `src/components/Shared/Navbar/PhotoSearch.jsx`, `src/utils/photoSearch.js`
- Test: `src/utils/photoSearch.test.mjs`

**Interfaces:**
- Consumes: `searchImage` (Task 3); `useAuth()` → `{ user, loading, openAuth }`.
- Produces: `needsSignIn(status: number) -> boolean` in `photoSearch.js` (true only for 401); exported constant `SIGN_IN_TO_SEARCH = "Sign in to search by image."`.

- [ ] **Step 1: Failing test:** `needsSignIn(401) === true`; `needsSignIn(429)`, `needsSignIn(0)`, `needsSignIn(503)` are false.
- [ ] **Step 2:** `node --test src/utils/photoSearch.test.mjs` → FAIL.
- [ ] **Step 3:** In SearchModal, when `!loading && !user`, `choosePhoto` (button, drop, paste) opens PhotoSearch with `message: SIGN_IN_TO_SEARCH` and `signIn: true` instead of a file. In PhotoSearch, an error with `signIn` (or a search answered 401 via `needsSignIn`) shows `SIGN_IN_TO_SEARCH` and a "Sign in" button calling `openAuth("login")`, styled like the popup's existing buttons. The photo button stays visible for everyone.
- [ ] **Step 4:** `npm test` and `npm run lint` → pass.

### Task 5: Opus checks end to end (local stack)

- [ ] Backend `npm test`, website `npm test` + `npm run lint` (test-runner, both repos in parallel).
- [ ] Browser, local website + API: signed out → prompt, Sign in opens the form; signed in free → searches work, the 11th within 7 days shows the limit message; a failed photo doesn't count; a Sponsor (set by hand in the local DB) is never refused.
- [ ] Commit each repo on its local `image-search-limits` branch.
