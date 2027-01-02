import express from "express";

// Internal Imports
import cors from "cors";
import morgan from "morgan";
import { config } from "./config/config.mjs";
import { corsPolicy } from "./middlewares/corsPolicy.mjs";
import globalErrorHandler from "./middlewares/errors/globalErrorHandler.mjs";
import indexRouter from "./routes/api/index.mjs";
import { publicUploads, cacheControlFor, NO_STORE } from "./middlewares/uploads/publicUploads.mjs";
import { checkRevalidateConfig } from "./utils/revalidate.mjs";
import { keepWebhookBody } from "./modules/polar/polar.webhook.mjs";
import { softNotFound } from "./middlewares/softNotFound.mjs";
import { cleanupFailedUploads } from "./middlewares/uploads/cleanupFailedUploads.mjs";
import { startSearchIndexing } from "./modules/search/search.indexer.mjs";
import { startPhotoSearchPurge } from "./modules/photoSearch/photoSearch.service.mjs";
import { startTextImageCleanup } from "./modules/textImage/textImage.service.mjs";
import { loadSupportEmail } from "./modules/siteSettings/siteSettings.service.mjs";
import { startDownloadPurge } from "./modules/activity/downloads.mjs";
import { startAdminLogPurge } from "./modules/admin/adminLog.mjs";
import { recordServerError, startDashboardPurge } from "./modules/dashboard/record.mjs";
import { startOptOutResend } from "./modules/auth/optOutResend.mjs";
import { ignoreUnreadable, readEvent } from "./modules/dashboard/siteEvents.mjs";
import { startPageChecks, stopPageChecks } from "./modules/dashboard/google/pageChecks.mjs";
import { cleanStop } from "./utils/cleanStop.mjs";

// Fix for BigInt serialization
BigInt.prototype.toJSON = function () {
  return this.toString();
};

const app = express();
const { countWrites, stop } = cleanStop();
// Server errors are kept for the dashboard
app.locals.onServerError = recordServerError;

// Middleware
// Before the body parsers, so a refused request still gets its CORS headers and a log line
app.use(cors(corsPolicy));
app.use(morgan("dev"));
app.use(countWrites);
app.use("/api/site-events", readEvent);
// Small on purpose: files do not go through these, they are read after the sign-in check
app.use(express.json({ limit: "1mb", verify: keepWebhookBody }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
// Express leaves the body undefined when nothing readable was sent; then the routes can say what is missing
app.use((req, res, next) => {
  req.body ??= {};
  next();
});
app.use("/api/site-events", ignoreUnreadable);
app.use(softNotFound);
app.use(cleanupFailedUploads);

// Disable caching for API responses to prevent 304 Not Modified issues
app.use("/api", (req, res, next) => {
  const cacheControl = cacheControlFor(req.baseUrl + req.path);
  res.set("Cache-Control", cacheControl);
  if (cacheControl === NO_STORE) {
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }
  next();
});

// Root route
app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "SketchShaper Backend API is running successfully 🚀",
    version: "1.0.0",
  });
});

// Routes
app.use("/api", indexRouter);
app.use("/api/uploads", publicUploads);

// Error Handler
app.use(globalErrorHandler);

app.listen(config.port, () => {
  console.log(
    `Server is running in ${config.mode} mode at http://${config.host}:${config.port}`,
  );
  checkRevalidateConfig();
  loadSupportEmail();
  startSearchIndexing();
  startPhotoSearchPurge();
  startTextImageCleanup();
  startDownloadPurge();
  startAdminLogPurge();
  startDashboardPurge();
  startOptOutResend();
  startPageChecks();
});

// pm2 restart and Ctrl+C: running saves finish first
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopPageChecks();
    stop().then(() => process.exit(0));
  });
}
