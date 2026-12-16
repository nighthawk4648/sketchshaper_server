# Image search limits (design, 2026-12-16)

## Why
Image search (search by photo) becomes a plan perk on /pricing. Today it is free and unlimited for every visitor, signed in or not, so the perk only means something once the API enforces limits.

## Decided by the user
- Signed-out visitors cannot use image search. Signed-in accounts can.
- Limits: free account 10 per week, Early Access 10 per day, PRO 30 per day, Sponsor unlimited.
- Users never see the numbers. Pricing cards say "Image search included" (Early Access), "Higher rate of image search" (PRO), "Unlimited image search" (Sponsor). The limit message names no number either.
- Text search stays free and unlimited for everyone.

## Approaches considered
1. **Browser calls the API directly with the login cookie (chosen).** The login cookie is host-only on api.sketchshaper.com with path /api, so only the API sees who is signed in. This is how sign-in, checkout and billing already work (authApi.js).
2. Keep the website's /api/assets/search-image route and forward the login. Not possible: the browser never sends the API's cookie to sketchshaper.com.
3. Count by IP address on the website. Rejected with signed-out access; also easy to dodge and unfair on shared networks.

## Rules (my calls, marked)
- The plan is the highest plan from any source (manual, Patreon, Polar), as `membershipOf` already decides. Blocked or no plan = free.
- Windows are rolling: free = last 7 days, paid = last 24 hours. (my call)
- Only searches that return results count; refused, unreadable or failed photos do not. Each select-area box is one search. (my call)
- Signed-out: 401 "Sign in to search by image." The check runs before the upload is read.
- Over the limit: 429 "You've reached your image search limit for now. Try again later, or upgrade for more." Sponsors never hit it.
- Two searches sent at the same moment may both pass the last free slot; accepted. (my call)
- Each use is one row (user, time). Rows older than 7 days are deleted for that user whenever a new one is written. (my call)

## Website
- Photo search posts straight to `${NEXT_PUBLIC_BACKEND_BASE_URL}/search/image` with credentials. The result mapping (`toPhotoMatch`) moves to a client-safe module; the old website route is deleted.
- Signed out: choosing, dropping or pasting a photo shows "Sign in to search by image." with a Sign in button (`openAuth("login")`). A 401 from the API shows the same.
- The 429 message is shown as the API sends it.

## Deploy
Backend first (migrate deploy + generate + pm2 restart api), then the website straight after: in between, the old website route gets 401 for everyone. The API's nginx block may need `client_max_body_size 6m;` like the sketchshaper.com block got, or photos over 1 MB fail with 413.
