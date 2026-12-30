import "dotenv/config";

const {
  MODE,
  DEV_PORT,
  PROD_PORT,
  DEV_HOST,
  PROD_HOST,
  JWT_SECRET,
  PATREON_CLIENT_ID,
  PATREON_CLIENT_SECRET,
  PATREON_REDIRECT_URI,
  PATREON_CAMPAIGN_ID,
  FRONTEND_URL,
  ADMIN_URL,
  BREVO_API_KEY,
  BREVO_LIST_ID,
  MAIL_FROM,
  MAIL_FROM_NAME,
  MAIL_REPLY_TO,
  TOKEN_ENCRYPTION_KEY,
  PATREON_BASE_URL,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URI,
  GOOGLE_BASE_URL,
  GOOGLE_SEARCH_SITE,
  GOOGLE_PAGE_CHECKS,
  POLAR_ACCESS_TOKEN,
  POLAR_WEBHOOK_SECRET,
  POLAR_API_URL,
  POLAR_OFFER_MONTHLY_ID,
  POLAR_OFFER_YEARLY_ID,
  POLAR_OFFER_FROM,
  POLAR_OFFER_UNTIL,
  MEILI_HOST,
  MEILI_API_KEY,
  IMAGE_EMBEDDER_URL,
} = process.env;

export const config = {
  mode: MODE,
  port: MODE === "dev" ? DEV_PORT : PROD_PORT,
  host: MODE === "dev" ? DEV_HOST : PROD_HOST,
  jwt_secret: JWT_SECRET,
  patreon_client_id: PATREON_CLIENT_ID,
  patreon_client_secret: PATREON_CLIENT_SECRET,
  patreon_redirect_uri: PATREON_REDIRECT_URI,
  patreon_campaign_id: PATREON_CAMPAIGN_ID,
  frontend_url: FRONTEND_URL,
  // Where the links in admin emails lead
  admin_url: (ADMIN_URL || (MODE === "dev" ? "http://localhost:5173" : "https://admin.sketchshaper.com")).replace(/\/+$/, ""),
  brevo_api_key: BREVO_API_KEY,
  // The Brevo contact list that opted-in members are kept in; empty = not configured
  brevo_list_id: Number(BREVO_LIST_ID) || null,
  mail_from: MAIL_FROM,
  mail_from_name: MAIL_FROM_NAME || "Sketch shaper",
  mail_reply_to: MAIL_REPLY_TO,
  token_encryption_key: TOKEN_ENCRYPTION_KEY,
  // Only tests point this at a fake Patreon
  patreon_base_url: (PATREON_BASE_URL || "https://www.patreon.com").replace(/\/+$/, ""),
  google_client_id: GOOGLE_CLIENT_ID,
  google_client_secret: GOOGLE_CLIENT_SECRET,
  google_redirect_uri: GOOGLE_REDIRECT_URI,
  // Only tests point this at a fake Google (it then serves /authorize, /token and /userinfo)
  google_authorize_url: GOOGLE_BASE_URL ? `${GOOGLE_BASE_URL}/authorize` : "https://accounts.google.com/o/oauth2/v2/auth",
  google_token_url: GOOGLE_BASE_URL ? `${GOOGLE_BASE_URL}/token` : "https://oauth2.googleapis.com/token",
  google_userinfo_url: GOOGLE_BASE_URL ? `${GOOGLE_BASE_URL}/userinfo` : "https://openidconnect.googleapis.com/v1/userinfo",
  // The Search Console property the dashboard reads, with the same key as the Indexing API
  google_search_site: GOOGLE_SEARCH_SITE || "sc-domain:sketchshaper.com",
  // The daily question to Google about the pages of the sitemap
  google_page_checks: GOOGLE_PAGE_CHECKS === "true" || MODE === "prod",
  polar_access_token: POLAR_ACCESS_TOKEN,
  polar_webhook_secret: POLAR_WEBHOOK_SECRET,
  // Production by default; local and test settings point at https://sandbox-api.polar.sh/v1 or a fake
  polar_api_url: (POLAR_API_URL || "https://api.polar.sh/v1").replace(/\/+$/, ""),
  // A sale on every plan: Polar's discount ids and the dates it runs, like 2026-12-29T00:00:00Z. Anything missing = no sale
  polar_offer: { monthly: POLAR_OFFER_MONTHLY_ID, yearly: POLAR_OFFER_YEARLY_ID, from: POLAR_OFFER_FROM, until: POLAR_OFFER_UNTIL },
  // The self-hosted Meilisearch for the catalog search; tests point the host at a dead port to test the database fallback
  meili_host: (MEILI_HOST || "http://127.0.0.1:7700").replace(/\/+$/, ""),
  meili_api_key: MEILI_API_KEY || undefined,
  // The image embedder (photo search) runs on this machine; this can point at another server later
  image_embedder_url: (IMAGE_EMBEDDER_URL || "http://127.0.0.1:5055").replace(/\/+$/, ""),
};
