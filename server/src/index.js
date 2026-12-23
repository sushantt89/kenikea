import "dotenv/config";
import path from "path";
import fs from "fs";
import express from "express";
import cors from "cors";
import { connectDB } from "./db.js";
import { requireAuth } from "./middleware/auth.js";
import { ensureDefaultAdmin } from "./services/auth.js";
import authRouter from "./routes/auth.js";
import workersRouter from "./routes/workers.js";
import jobsRouter from "./routes/jobs.js";
import notificationsRouter from "./routes/notifications.js";
import pushRouter from "./routes/push.js";
import publicPhotosRouter from "./routes/publicPhotos.js";
import extensionRouter, { extensionKeyRouter } from "./routes/extension.js";
import { rememberOrigin } from "./utils/appOrigin.js";
import { isPushConfigured } from "./services/push.js";
import { checkCalendarDeclines } from "./services/declineSync.js";
import { checkNewAvailabilitySubmissions } from "./services/availabilitySync.js";
import { clientDistPath, isSingleServiceDeployment } from "./utils/deployment.js";
import { PRIVACY_POLICY_HTML } from "./utils/legalPages.js";

const app = express();

// Needed for req.protocol to correctly report "https" (not "http") once
// this sits behind Render's reverse proxy, which terminates TLS and
// forwards the original scheme via X-Forwarded-Proto - without this,
// Express ignores that header and req.protocol is always "http" no matter
// what the real external request used. Used by routes/auth.js's password
// reset email to build a correct link when CLIENT_ORIGIN isn't set (see
// its resolveClientOrigin()) - harmless locally, where there's no proxy.
app.set("trust proxy", 1);

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
// Public photo upload (the link in a calendar invite) - must come BEFORE the
// global 1mb JSON parser below, since it brings its own larger limit.
app.use("/api/public/photos", publicPhotosRouter);
// The admin's "add attachment" upload (POST /api/jobs/:id/photos) carries a
// photo/PDF and has its own larger JSON limit in routes/jobs.js.
const jsonParser = express.json({ limit: "1mb" });
app.use((req, res, next) =>
  req.method === "POST" && /^\/api\/(jobs\/[^/]+\/photos|ext\/jobs\/[^/]+\/files)$/.test(req.path)
    ? next()
    : jsonParser(req, res, next)
);

app.get("/api/health", (req, res) => res.json({ ok: true }));

// /api/auth handles its own auth per-route (login is intentionally public;
// see routes/auth.js) - everything else requires being logged in.
app.use("/api/auth", authRouter);
app.use("/api/workers", requireAuth, workersRouter);
app.use("/api/jobs", requireAuth, rememberOrigin, jobsRouter);
// The Chrome add-on that sends attachments to Beehiive (key made in Settings).
app.use("/api/extension-key", requireAuth, extensionKeyRouter);
app.use("/api/ext", extensionRouter);
app.use("/api/notifications", requireAuth, notificationsRouter);
app.use("/api/push", requireAuth, pushRouter);

// 404 for unknown API routes
app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// Required by Google's OAuth consent screen once this app is published to
// production (see README - "Switching the connected Google account") -
// Google needs a real, publicly reachable privacy policy URL. Registered
// here (before the SPA catch-all below) so it's served as plain HTML and
// reachable at <your-domain>/privacy regardless of the client build. The
// app's own root ("/") already works fine as the "homepage" URL Google
// also asks for - no separate route needed for that one.
app.get("/privacy", (req, res) => {
  res.type("html").send(PRIVACY_POLICY_HTML);
});

// Serve the built React app (see README > Deploying it live) so this one
// server can host both the API and the frontend - simplest single-service
// setup for a host like Render, and means there's no separate CORS story in
// production since everything's same-origin. Only kicks in once
// `npm run build` has actually produced client/dist; in normal local
// development that folder doesn't exist (the client instead runs on its own
// via Vite's dev server on :5173, proxying /api to this server - see
// client/vite.config.js), so none of this changes local dev at all. (See
// utils/deployment.js - routes/auth.js's password-reset email asks the
// same isSingleServiceDeployment question to pick the right link.)
if (isSingleServiceDeployment) {
  app.use(express.static(clientDistPath));
  // Anything left over that isn't an /api request (already handled/404'd
  // above) is a client-side route (react-router) - hand back index.html and
  // let the browser's React app take it from there, same as any SPA.
  app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path.join(clientDistPath, "index.html"));
  });
}

// Central error handler
app.use((err, req, res, next) => {
  console.error(err);
  if (err.name === "ValidationError") {
    return res.status(400).json({ error: err.message });
  }
  if (err.code === 11000) {
    return res.status(409).json({ error: "A record with that value already exists (duplicate email?)" });
  }
  res.status(500).json({ error: "Something went wrong on the server" });
});

const PORT = process.env.PORT || 5000;

// Notifications are normally created as a side effect of someone's open app
// polling (see routes/notifications.js) - which means nothing would ever be
// PUSHED to a phone while nobody has the app open. When push is set up,
// this runs the same two checks on a timer so a decline or a new
// availability submission is caught (and pushed) on its own. Only runs
// while the server process is awake - a host that sleeps an idle service
// (e.g. Render's free plan) pauses it too. Set BACKGROUND_CHECK_MS=0 to
// turn it off, or to another number of milliseconds to change the 2-minute
// default.
function startBackgroundChecks() {
  if (!isPushConfigured()) return;
  const everyMs = process.env.BACKGROUND_CHECK_MS === undefined ? 120000 : Number(process.env.BACKGROUND_CHECK_MS);
  if (!Number.isFinite(everyMs) || everyMs <= 0) return;

  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await checkCalendarDeclines();
      await checkNewAvailabilitySubmissions();
    } catch (err) {
      console.error("[background] check failed:", err.message);
    } finally {
      running = false;
    }
  }, everyMs);
  console.log(`[server] background notification checks every ${Math.round(everyMs / 1000)}s (push is on)`);
}

async function start() {
  try {
    await connectDB();
  } catch (err) {
    console.error("[startup] failed to connect to MongoDB:", err.message);
    console.error(
      "[startup] make sure MongoDB is running and MONGO_URI in .env is correct. See README.md."
    );
    process.exit(1);
  }

  try {
    await ensureDefaultAdmin();
  } catch (err) {
    console.error("[startup] failed to set up a default login:", err.message);
    console.error("[startup] see README > Login & user accounts for the AUTH_SECRET setup step.");
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`[server] listening on http://localhost:${PORT}`);
  });

  startBackgroundChecks();
}

start();
