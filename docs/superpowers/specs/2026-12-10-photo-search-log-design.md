# Photo search: "We don't have X yet" (B) + admin search log

Date: 2026-12-10. Repos: backend (`nighthawk-server-mysql_version`), admin (`NightHawk_Admin_Dashboard-main`), website (`nighthawkk-noyon`).

## Why

Photo search is live (SigLIP2 fingerprints, Meilisearch, group vote "C"). Two gaps:

1. When someone searches for a thing the catalogue does not have (a mirror, a rug, stairs), the popup still shows lamps or sofas as if they were matches.
2. The owner cannot see what people look for, so they cannot tell which models to add next.

Goal: tell the visitor plainly when we don't have the thing, still show the nearest look-alikes (same colour or texture is useful to them), and give the owner an admin page of recent photo searches with small photos, so they can grow the catalogue and B's word list.

## Goals

- B: a zero-shot "what is it?" check on every photo search, using precomputed SigLIP2 text vectors for a fixed list of words.
- The popup says "We don't have <plural> yet" and still shows the nearest results under it.
- Every photo search is logged with a small copy of the searched picture; rows and pictures are deleted after 30 days.
- Admin page "Photo searches": newest first, with picture, guess and result facts, plus a count per guess.
- Privacy page text that says what is kept and for how long.

## Non-goals

- No AI tags, no colour filter, no paid APIs (free self-hosted models only).
- No per-row delete or export in the admin page (30-day purge covers it).
- No change to the cut-off (0.60), close line (0.70), limit (20) or vote C.
- The text model never runs on the server; only its precomputed vectors ship.

## Anti-goals (a failure even if it works)

- B refusing a thing we do sell. Bench: 0 of 65 real items refused at margin 0.02. Keep that rule exact.
- Search photos reachable by anyone but a logged-in admin (they show people's homes).
- A logging failure breaking or slowing a search.
- Pictures kept longer than 30 days (except the database backups, see Privacy).

## Decided by the owner

- B goes live as a growing word list (they accepted that it only knows listed kinds; unknown kinds fall back to today's search).
- On "don't have": message plus nearest look-alikes underneath.
- Log option 2: small copies of the searched pictures, deleted after 30 days.
- Store the pictures in the database (not files).

## Approaches considered (storage)

1. **Pictures in the database next to each row (chosen).** ~10 KB each; one delete removes row and picture together; never reachable through the public `/api/uploads` static route. Cost: the nightly DB backup keeps 7 days, so a deleted picture can live in a backup up to ~37 days.
2. Files in a private folder + DB rows. Clean-up must keep two stores in step, and the folder must stay outside `uploads/`. More to go wrong for no gain at this size.
3. No pictures, only B's guess. Rejected: hides exactly the unknown kinds the owner needs to see.

## Design

### B: word list and decision (backend)

- Source of truth: the bench test `~/Documents/image-search-test/quality.js` (`LABELS`, margin rule). Results in `quality.html`.
- Each label has: `name` (prompt word, e.g. "mirror"), `kind` (`have` | `missing` | `off`), and for `missing` a `plural` for the message ("mirrors", "TVs", "stairs").
- Start from the bench list and add `missing`: stairs, bicycle, ceiling fan, bathtub, toilet, sink. Only add kinds the catalogue does not sell: check the live sub-categories first (e.g. wardrobe is a `have`, it sits in Storages).
- Vectors: a one-off script in the backend (`scripts/makeImageLabels.mjs`) loads the SigLIP2 text model (`onnx-community/siglip2-base-patch16-224-ONNX`, `text_model.onnx`, fp32, tokenizer padding `max_length` 64), embeds `a photo of a <name>.` for each label, normalises to length 1, writes `src/modules/search/imageLabels.json` (`[{ name, kind, plural?, vector: [768 numbers, 5 decimals] }]`). The JSON is committed; the script is run by a developer when the list changes. The text model is not added to the server.
- Decision, per search, using the same image vector the search uses: cosine against every label; `top` = best label; `other` = best label of a different kind; `margin = top - other`.
  - `top.kind === "missing"` and `margin >= 0.02` → `notInCatalog: top.plural`. Results are returned as today.
  - `top.kind === "off"` and `margin >= 0.02` → treated as "No close match": `result: []`.
  - otherwise → today's behaviour.
- Margin lives in `IMAGE_SEARCH` (`labelMargin: 0.02`). Pure function in `image.search.mjs` with a test.

### API change

`POST /api/search/image` (unchanged input; new optional query `?area=1` when the picture is a box crop).
Response `data`: `{ result, fallback, notInCatalog?: "mirrors" }`. B runs in both the Meilisearch and the DB-fallback path.

### Log (backend)

New Prisma model `PhotoSearch` (migration per the repo's rules; never `migrate dev`):

| field | type | note |
|---|---|---|
| id | Int, autoincrement | |
| created_at | DateTime, default now, indexed | purge + order |
| area | Boolean | box crop or whole photo |
| guess | VarChar(100) | top label name |
| guess_kind | VarChar(10) | have / missing / off |
| margin | Float | |
| best_score | Float, nullable | best cosine, null when no hit above cut-off |
| results | Int | number returned |
| first_sub_category | VarChar(191), nullable | name of the first result's sub-category |
| outcome | VarChar(20) | `results` / `not_in_catalog` / `no_match` |
| thumb | Bytes (MediumBlob) | WebP, longest side 200 px, quality ~70, made with sharp from the received picture |

- Written after the response is sent (fire and forget, errors logged with no picture data). Never blocks or fails a search.
- Purge: rows older than 30 days, once at start and every 24 h (same pattern as `startSearchIndexing`).
- Admin routes, all behind `verifyAdminAuth`:
  - `GET /api/photo-searches?page=&limit=&guess=` → rows without `thumb`, newest first, with total.
  - `GET /api/photo-searches/stats` → count per `guess` and per `outcome` over the last 30 days.
  - `GET /api/photo-searches/:id/thumb` → `image/webp`, `Cache-Control: private, no-store`.

### Admin page

- Menu entry "Photo searches", route `/admin/photo-searches`, built like the Members page (same table, paging and fetching style).
- Top: counts per guess (e.g. "mirror 14", "stairs 6"), click filters the list.
- Rows: picture (~80 px, from the thumb route with the admin cookie), date/time, whole/box, guess (+ kind), outcome, best score, first sub-category.

### Website

- `PhotoSearch.jsx` sends `?area=1` when the user drew a box; the route `/api/assets/search-image` passes the query and `notInCatalog` through.
- When `notInCatalog` is set: a line above the results, "We don't have <plural> yet. Here are the closest looks we have:" followed by the normal Close / Related sections.

### Privacy

The privacy page lives in the database (admin → Footer Pages). Claude writes the paragraph; the owner pastes it. It must say: photo searches keep a small copy (200 px) of the searched picture with the search result, to improve the catalogue; deleted after 30 days; database backups may keep it up to 7 more days; not shared; only admins see it.

## Left to the builder

- Exact Prisma migration name, file layout inside `src/modules/search/`, admin component structure.
- Rounding of vectors in the JSON, sharp options.
- Tests: margin decision (missing / off / have / below margin), log row building (no throw on bad input), purge query cutoff, admin routes require admin. Existing suites must stay green.

## Rollout

Backend first (migration deploy + generate, restart `api`), then website and admin together. The owner commits and deploys.
