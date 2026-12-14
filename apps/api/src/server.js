const path = require("path");
require("dotenv").config();
const express = require("express"); const helmet = require("helmet"); const cors = require("cors");
const db = require("./services/db");
const { logProviderError } = require("./services/errorLogger"); const statusRoute = require("./routes/status"); const authRoute = require("./routes/auth");
const tenantAuth = require("./middleware/tenantAuth"); const queryRoute = require("./routes/query"); const documentsRoute = require("./routes/documents");
const acknowledgmentsRoute = require("./routes/acknowledgments"); const adminRoute = require("./routes/admin"); const referentRoute = require("./routes/referent");
const providerAuth = require("./middleware/providerAuth");
const providerRoute = require("./routes/provider");
const app = express();
app.set("trust proxy", 1);
app.use(helmet());
const ALLOWED_ORIGINS = new Set(
  (process.env.CORS_ALLOWED_ORIGINS || "https://bob-acr-api.osc-fr1.scalingo.io,https://bob-acr-admin.osc-fr1.scalingo.io,https://teams.microsoft.com,https://teams.cloud.microsoft")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean)
);
app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true);
    if (
      ALLOWED_ORIGINS.has(origin) ||
      origin.startsWith("chrome-extension://") ||
      origin.startsWith("extension://") ||
      (process.env.NODE_ENV !== "production" && (() => { try { const u = new URL(origin); return u.hostname === "localhost" || u.hostname === "127.0.0.1"; } catch { return false; } })())
    ) {
      return cb(null, true);
    }
    return cb(new Error("CORS origin not allowed"));
  },
  credentials: true,
}));
app.use(express.json({ limit: "2mb" }));

function createRateLimiter({ windowMs, max, keyFn, message }) {
  const buckets = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(k);
    }
  }, Math.max(windowMs, 10000));
  if (typeof timer.unref === "function") timer.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = keyFn ? keyFn(req) : (req.ip || "unknown");
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set("Retry-After", String(retryAfterSec));
      return res.status(429).json({ error: message || "Trop de requêtes, réessayez plus tard." });
    }
    return next();
  };
}

const authRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  keyFn: (req) => `auth:${req.ip || "unknown"}`,
  message: "Trop de tentatives d'authentification. Réessayez dans une minute.",
});

const queryRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 300,
  keyFn: (req) => `query:${req.tenant?.id || req.ip || "unknown"}`,
  message: "Limite de requêtes RAG atteinte. Réessayez dans une minute.",
});

const referentRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  keyFn: (req) => `referent:${req.ip || "unknown"}`,
  message: "Trop de requêtes sur l'espace référent/widget. Réessayez dans une minute.",
});
const scopedReferentRateLimiter = (req, res, next) => {
  if (req.path.startsWith("/referent") || req.path.startsWith("/widget")) {
    return referentRateLimiter(req, res, next);
  }
  return next();
};
app.get("/health", (req, res) => res.json({ status: "ok", service: "bob-api-gateway" }));
app.get("/health/db", async (req, res) => { try { const r = await db.query("SELECT 1 AS ok, current_database() AS database"); res.json({ status: "ok", db: r.rows[0] }); } catch (err) { res.status(500).json({ status: "error", message: "Database connection failed" }); } });
app.use("/auth", authRateLimiter, authRoute); app.use("/api", statusRoute); app.use("/api", scopedReferentRateLimiter, referentRoute);
app.use("/provider-assets", express.static(path.join(__dirname, "../public")));
app.get("/favicon.ico", (req, res) => res.status(204).end());
const webAdminDist = path.join(__dirname, "../../web-admin/dist");

app.get("/", (req, res) => res.redirect(302, "/admin-console/"));

app.get("/admin-console", (req, res, next) => {
  if (!req.originalUrl.split("?")[0].endsWith("/")) {
    const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    return res.redirect(301, "/admin-console/" + qs);
  }
  return next();
});
app.use("/admin-console", express.static(webAdminDist, { index: false }));
app.get("/admin-console/*", (req, res) => {
  if (req.path.startsWith("/admin-console/assets/")) {
    return res.status(404).type("text/plain").send("Asset not found");
  }
  res.setHeader("Cache-Control", "no-store");
  return res.sendFile(path.join(webAdminDist, "index.html"));
});

app.get("/referent-console", (req, res, next) => {
  if (!req.originalUrl.split("?")[0].endsWith("/")) {
    const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    return res.redirect(301, "/referent-console/" + qs);
  }
  return next();
});
app.use("/referent-console", express.static(webAdminDist, { index: false }));
app.get("/referent-console/*", (req, res) => {
  if (req.path.startsWith("/referent-console/assets/")) {
    return res.status(404).type("text/plain").send("Asset not found");
  }
  res.setHeader("Cache-Control", "no-store");
  return res.sendFile(path.join(webAdminDist, "index.html"));
});

app.get("/provider-console", (req, res) => { res.setHeader("Cache-Control", "no-store"); return res.sendFile(path.join(__dirname, "../public/provider-dashboard.html")); });
app.use("/api/provider", providerAuth, providerRoute);
app.use("/api/query", tenantAuth, queryRateLimiter); app.use("/api", tenantAuth, queryRoute); app.use("/api", tenantAuth, documentsRoute); app.use("/api", tenantAuth, acknowledgmentsRoute); app.use("/api", tenantAuth, tenantAuth.requireAdminRole, adminRoute);
app.use(async (err, req, res, next) => {
  console.error("[Express Error]", err);
  await logProviderError({
    tenantId: req.tenant?.id || null,
    category: req.path?.includes("/query") ? "rag_query" : req.path?.includes("/auth") ? "sso_auth" : "api_gateway",
    severity: "error",
    errorCode: err.code || "UNHANDLED_API_ERROR",
    summary: err.message || "Erreur interne API",
    endpoint: `${req.method} ${req.originalUrl || req.path}`,
  });
  if (res.headersSent) return next(err);
  return res.status(err.status || 500).json({ error: "Erreur interne du serveur" });
});

const PORT = process.env.PORT || 3000; app.listen(PORT, () => console.log("BOB API Gateway sur http://localhost:" + PORT));