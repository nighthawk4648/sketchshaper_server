# Graph Report - nighthawk-server-mysql_version  (2026-11-29)

## Corpus Check
- 178 files · ~53,098 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 3 file(s) not represented in the graph (top: (none) 1, .toml 1, .prisma 1)

## Summary
- 803 nodes · 1965 edges · 39 communities (32 shown, 7 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 31 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `e378137d`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- index.mjs
- patreon.controller.mjs
- session.mjs
- contact.controller.mjs
- package.json
- extension.test.mjs
- pro.service.mjs
- google.test.mjs
- googleIndexer.mjs
- ChunkUploadHelper
- auth.service.mjs
- AssetService
- prisma.mjs
- auth.route.mjs
- adminSession.test.mjs
- ref_node_assert
- assetDownload.test.mjs
- asset.controller.mjs
- publicUploads.test.mjs
- auth.test.mjs
- BlogService
- ref_path
- asset.route.mjs
- members.test.mjs
- SketchShaper - Backend API Server
- contactMemberPlan.test.mjs
- sanitizeSlug
- compilerOptions
- cleanupFailedUploads.test.mjs
- corsPolicy.test.mjs
- AdminService
- ExtensionDownloadService
- removeUploads
- oldFiles
- isArrayElementExist
- softNotFound.test.mjs
- setup-patreon.sh

## God Nodes (most connected - your core abstractions)
1. `prisma` - 40 edges
2. `removeUploads()` - 39 edges
3. `express` - 39 edges
4. `isArrayElementExist()` - 35 edges
5. `oldFiles()` - 34 edges
6. `AuthError` - 29 edges
7. `responseHandler()` - 24 edges
8. `AssetService` - 22 edges
9. `catchError()` - 22 edges
10. `config` - 21 edges

## Surprising Connections (you probably didn't know these)
- `run()` --calls--> `revalidateFrontend()`  [EXTRACTED]
  src/utils/revalidate.test.mjs → src/utils/revalidate.mjs
- `requireEmail()` --calls--> `AuthError`  [EXTRACTED]
  src/modules/auth/auth.controller.mjs → src/modules/auth/auth.service.mjs
- `requireSession()` --calls--> `AuthError`  [EXTRACTED]
  src/modules/auth/auth.controller.mjs → src/modules/auth/auth.service.mjs
- `extensionSession()` --calls--> `AuthError`  [EXTRACTED]
  src/modules/extension/extension.controller.mjs → src/modules/auth/auth.service.mjs
- `approveLogin()` --calls--> `AuthError`  [EXTRACTED]
  src/modules/extension/extension.service.mjs → src/modules/auth/auth.service.mjs

## Import Cycles
- None detected.

## Communities (39 total, 7 thin omitted)

### Community 0 - "index.mjs"
Cohesion: 0.15
Nodes (17): express, __dirname, __filename, upload, blogsRouter, categoryRouter, contactRouter, extensionDownloadRouter (+9 more)

### Community 1 - "patreon.controller.mjs"
Cohesion: 0.16
Nodes (19): resolveAccount(), SignInError, signInWithGoogle(), exchangeCode(), fetchIdentity(), parseIdentity(), PatreonApiError, refreshTokens() (+11 more)

### Community 2 - "session.mjs"
Cohesion: 0.07
Nodes (58): config, ADMIN_ORIGINS, SAFE_METHODS, catchError(), AdminController, AuthController, describe(), ok() (+50 more)

### Community 3 - "contact.controller.mjs"
Cohesion: 0.09
Nodes (19): RFC-5987, ALLOWED_MIME_TYPES, BACKEND_ROOT, __dirname, __filename, handleContactUpload(), PRIVATE_CONTACT_DIR, storage (+11 more)

### Community 4 - "package.json"
Cohesion: 0.06
Nodes (41): author, dependencies, axios@^1.20.0, bcrypt@^6.0.0, cors@^2.8.6, dotenv@^18.0.8, express@^5.3.0, googleapis@^189.0.0 (+33 more)

### Community 5 - "extension.test.mjs"
Cohesion: 0.05
Nodes (36): app, approve(), call(), connect(), cookieFor(), download(), fakeReq, filePath (+28 more)

### Community 6 - "pro.service.mjs"
Cohesion: 0.06
Nodes (59): AuthError, approveLogin(), extensionUser(), pollLogin(), startLogin(), ACCESS, addPayment(), adFreeWhere() (+51 more)

### Community 7 - "google.test.mjs"
Cohesion: 0.21
Nodes (9): startFakeGoogle(), app, browserLogin(), cookie(), fakeReq, mail(), person(), server (+1 more)

### Community 8 - "googleIndexer.mjs"
Cohesion: 0.17
Nodes (20): main(), printUsageAndExit(), sleep(), urls, authCache, buildCanonicalAssetUrl(), __dirname, getCredentials() (+12 more)

### Community 9 - "ChunkUploadHelper"
Cohesion: 0.17
Nodes (6): ChunkUploadHelper, mkdir, readdir, stat, unlink, writeFile

### Community 10 - "auth.service.mjs"
Cohesion: 0.10
Nodes (26): requireEmail(), AuthService, consumeToken(), DUMMY_HASH, hashToken(), issueToken(), optInFields(), sendQuietly() (+18 more)

### Community 12 - "prisma.mjs"
Cohesion: 0.22
Nodes (5): adapter, databaseUrl, prisma, CommonService, FILE_COLUMNS

### Community 13 - "auth.route.mjs"
Cohesion: 0.18
Nodes (15): isTrustedSiteOrigin(), requireTrustedOrigin(), SITE_ORIGINS, authRouter, byIp(), byIp(), extensionRouter, googleRouter (+7 more)

### Community 14 - "adminSession.test.mjs"
Cohesion: 0.14
Nodes (12): jsonwebtoken@^9.0.3, jsonwebtoken, app, fakeReq, server, READ_ONLY_METHODS, requireAdminForWrites(), app (+4 more)

### Community 15 - "ref_node_assert"
Cohesion: 0.22
Nodes (4): sanitizeFileName(), storage, noWait, run()

### Community 16 - "assetDownload.test.mjs"
Cohesion: 0.12
Nodes (7): app, content, dir, png, server, stamp, uploadsRoot

### Community 17 - "asset.controller.mjs"
Cohesion: 0.23
Nodes (7): ACCESS_TYPES, AssetController, filterExistingAssetIds(), getLinkedParentTags(), LINKED_ASSET_SELECT, MAX_LINKED_ASSETS, parseLinkedIds()

### Community 18 - "publicUploads.test.mjs"
Cohesion: 0.16
Nodes (14): loadApp(), cacheControlFor(), isPrivateUpload(), LONG_CACHE, NO_STORE, publicUploads, refusePrivate(), ours (+6 more)

### Community 19 - "auth.test.mjs"
Cohesion: 0.15
Nodes (9): app, cookieOf(), fakeReq, IP, loginCookie(), post(), server, stamp (+1 more)

### Community 21 - "ref_path"
Cohesion: 0.16
Nodes (7): all, names, stamp, uploads, rename, stamp, uploads

### Community 22 - "asset.route.mjs"
Cohesion: 0.40
Nodes (3): chunkUpload, storage, assetRouter

### Community 23 - "members.test.mjs"
Cohesion: 0.21
Nodes (9): app, call(), fakeReq, list(), pay(), server, setAccess(), stamp (+1 more)

### Community 25 - "SketchShaper - Backend API Server"
Cohesion: 0.18
Nodes (10): 1. Install Dependencies, 2. Generate Prisma Client, 3. Run Development Server, ⚙️ Environment Configuration, 🚀 Getting Started, 🚢 Production Deployment (PM2), 📁 Project Structure, 🔒 Security Best Practices (+2 more)

### Community 26 - "contactMemberPlan.test.mjs"
Cohesion: 0.22
Nodes (5): globalErrorHandler(), app, fakeReq, server, stamp

### Community 27 - "sanitizeSlug"
Cohesion: 0.14
Nodes (3): CategoryService, PageService, sanitizeSlug()

### Community 28 - "compilerOptions"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, checkJs, module, moduleResolution, noEmit, target, exclude (+1 more)

### Community 30 - "cleanupFailedUploads.test.mjs"
Cohesion: 0.22
Nodes (4): app, server, stamp, uploads

### Community 31 - "corsPolicy.test.mjs"
Cohesion: 0.32
Nodes (5): corsOptionsFor(), corsPolicy(), SITES, app, server

### Community 34 - "removeUploads"
Cohesion: 0.12
Nodes (5): cleanupFailedUploads(), GalleryService, SliderService, isReferenced(), removeUploads()

### Community 35 - "oldFiles"
Cohesion: 0.14
Nodes (4): InnovativeFurnituresService, SubCategoryService, assetFiles(), oldFiles()

### Community 37 - "isArrayElementExist"
Cohesion: 0.12
Nodes (4): GeneralService, SocialService, SupportedByService, isArrayElementExist()

### Community 39 - "softNotFound.test.mjs"
Cohesion: 0.40
Nodes (3): softNotFound(), app, server

## Knowledge Gaps
- **1 isolated node(s):** `RFC-5987`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 288 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **7 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `prisma` connect `prisma.mjs` to `patreon.controller.mjs`, `session.mjs`, `contact.controller.mjs`, `pro.service.mjs`, `googleIndexer.mjs`, `auth.service.mjs`, `adminSession.test.mjs`, `assetDownload.test.mjs`, `asset.controller.mjs`, `auth.test.mjs`, `ref_path`, `members.test.mjs`, `contactMemberPlan.test.mjs`, `sanitizeSlug`, `cleanupFailedUploads.test.mjs`?**
  _High betweenness centrality (0.112) - this node is a cross-community bridge._
- **What connects `RFC-5987` to the rest of the system?**
  _1 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `session.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.0658835546475996 - nodes in this community are weakly interconnected._
- **Why does `express` connect `index.mjs` to `package.json`, `extension.test.mjs`, `softNotFound.test.mjs`, `google.test.mjs`, `auth.route.mjs`, `adminSession.test.mjs`, `assetDownload.test.mjs`, `publicUploads.test.mjs`, `auth.test.mjs`, `asset.route.mjs`, `members.test.mjs`, `contactMemberPlan.test.mjs`, `cleanupFailedUploads.test.mjs`, `corsPolicy.test.mjs`?**
  _High betweenness centrality (0.082) - this node is a cross-community bridge._
- **Should `contact.controller.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.08912655971479501 - nodes in this community are weakly interconnected._
- **Why does `removeUploads()` connect `removeUploads` to `oldFiles`, `isArrayElementExist`, `AssetService`, `prisma.mjs`, `asset.controller.mjs`, `BlogService`, `ref_path`, `sanitizeSlug`?**
  _High betweenness centrality (0.033) - this node is a cross-community bridge._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.057004830917874394 - nodes in this community are weakly interconnected._