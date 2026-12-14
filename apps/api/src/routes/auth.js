const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const { logProviderError } = require('../services/errorLogger');
const express = require("express");
const db = require("../services/db");
const tenantAuth = require("../middleware/tenantAuth");
const { ADMIN_USER_ROLES, sha256, hashPassword, verifyPassword, signOAuthState, verifyOAuthState, decodeJwtPayload, resolveOidcEndpoints, createUserSession, findTenantByEmailDomain } = require("../services/authService");
const router = express.Router();
async function withTenantClient(tenantId, fn) {
  if (!tenantId) throw new Error("tenantId requis pour le contexte RLS");
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [String(tenantId)]);
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
function getPublicApiUrl(req) { if (process.env.API_PUBLIC_URL) return process.env.API_PUBLIC_URL.replace(/\/$/, ""); return (req.headers["x-forwarded-proto"] || req.protocol || "https") + "://" + req.get("host"); }
function getDefaultRedirectUrl() {
  if (process.env.ADMIN_APP_URL) return process.env.ADMIN_APP_URL.replace(/\/$/, "");
  if (process.env.NODE_ENV !== "production") return "http://localhost:5174";
  throw new Error("ADMIN_APP_URL manquant en production");
}
function getAllowedRedirectOrigins() {
  const rawList = [
    process.env.ADMIN_APP_URL,
    process.env.APP_URL,
    ...(process.env.ALLOWED_REDIRECT_URIS || "").split(","),
  ];
  if (process.env.NODE_ENV !== "production") {
    rawList.push("http://localhost:5174", "http://localhost:3000", "http://127.0.0.1:5174");
  }
  const origins = new Set();
  for (const item of rawList) {
    const trimmed = String(item || "").trim();
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol === "http:" || u.protocol === "https:") {
        origins.add(u.origin);
      }
    } catch (_) {}
  }
  return origins;
}
function sanitizeRedirectUri(candidate) {
  const fallback = getDefaultRedirectUrl();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(String(candidate).trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
    const allowed = getAllowedRedirectOrigins();
    if (allowed.has(parsed.origin)) return parsed.toString();
    return fallback;
  } catch (_) {
    return fallback;
  }
}
router.post("/discover", async (req, res) => { try { const email = String(req.body?.email || "").trim().toLowerCase(); const tenantSlug = String(req.body?.tenantSlug || "").trim().toLowerCase(); let tenant = null; if (tenantSlug) { const { rows } = await db.query("SELECT id, name, slug, auth_mode, sso_provider FROM tenants WHERE slug = $1 LIMIT 1", [tenantSlug]); tenant = rows[0] || null; } else if (email.includes("@")) { tenant = await findTenantByEmailDomain(email); } if (!tenant) return res.status(404).json({ error: "Aucune organisation rattachée à cet email." }); if (tenant.auth_mode === "sso") { const redirectUri = sanitizeRedirectUri(req.body?.redirectUri); const loginUrl = getPublicApiUrl(req) + "/auth/sso/login?tenantId=" + encodeURIComponent(tenant.id) + "&email=" + encodeURIComponent(email) + "&redirectUri=" + encodeURIComponent(redirectUri); return res.json({ mode: "sso", tenantId: tenant.id, tenantName: tenant.name, ssoProvider: tenant.sso_provider || "oidc", loginUrl }); } return res.json({ mode: "local_email", tenantId: tenant.id, tenantName: tenant.name }); } catch (err) {
    await logProviderError({
      tenantId: req.tenant?.id || req.body?.tenant_id || null,
      category: 'sso_auth',
      severity: 'warning',
      errorCode: err?.code || 'SSO_AUTH_FAIL',
      httpStatus: 500,
      summary: err?.message || 'Erreur flux authentification ou callback OIDC',
      endpoint: `${req.method} ${req.originalUrl || req.path}`,
      recommendedAction: 'Vérifier Issuer URL, Client ID/Secret OIDC et domaines autorisés du tenant.',
    }); console.error("Erreur POST /auth/discover:", err); return res.status(500).json({ error: "Erreur détection mode authentification" }); } });
router.post("/login", async (req, res) => { try { const email = String(req.body?.email || "").trim().toLowerCase(); const password = String(req.body?.password || ""); if (!email || !password) return res.status(400).json({ error: "Email et mot de passe requis" }); const tenant = await findTenantByEmailDomain(email); if (!tenant) return res.status(401).json({ error: "Identifiants invalides" }); if (tenant.auth_mode === "sso") return res.status(403).json({ error: "Connexion SSO imposée pour cette organisation", mode: "sso" }); const user = await withTenantClient(tenant.id, async (client) => { const { rows } = await client.query("SELECT id, tenant_id, email, full_name, role, password_hash, is_active FROM users WHERE tenant_id = $1 AND LOWER(email) = $2 LIMIT 1", [tenant.id, email]); const u = rows[0]; if (!u || !u.is_active || !verifyPassword(password, u.password_hash)) return null; await client.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [u.id]); return u; }); if (!user) return res.status(401).json({ error: "Identifiants invalides" }); const session = await createUserSession({ tenantId: tenant.id, userId: user.id, authMethod: "local_email" }); return res.json({ token: session.token, expiresAt: session.expiresAt, user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role, tenantId: tenant.id, tenantName: tenant.name } }); } catch (err) { console.error("Erreur POST /auth/login:", err); return res.status(500).json({ error: "Erreur connexion" }); } });
router.get("/sso/login", async (req, res) => { try { const tenantId = String(req.query.tenantId || "").trim(); const loginHint = String(req.query.email || "").trim(); const redirectUri = sanitizeRedirectUri(req.query.redirectUri); if (!tenantId) return res.status(400).json({ error: "tenantId requis" }); const { rows } = await db.query("SELECT id, name, auth_mode, sso_issuer_url, sso_client_id, sso_authorize_url, sso_token_url, sso_userinfo_url, sso_scopes FROM tenants WHERE id = $1 LIMIT 1", [tenantId]); const tenant = rows[0]; if (!tenant || tenant.auth_mode !== "sso") return res.status(400).json({ error: "SSO non activé" }); if (!tenant.sso_client_id) return res.status(500).json({ error: "sso_client_id manquant" }); const oidc = await resolveOidcEndpoints(tenant); const authUrl = new URL(oidc.authorization_endpoint); authUrl.searchParams.set("client_id", tenant.sso_client_id); authUrl.searchParams.set("response_type", "code"); authUrl.searchParams.set("scope", tenant.sso_scopes || "openid profile email"); authUrl.searchParams.set("redirect_uri", getPublicApiUrl(req) + "/auth/sso/callback"); authUrl.searchParams.set("state", signOAuthState({ tenantId: tenant.id, redirectUri })); if (loginHint) authUrl.searchParams.set("login_hint", loginHint); return res.redirect(authUrl.toString()); } catch (err) { await logProviderError({ tenantId: req.query?.tenantId || null, category: "sso_auth", severity: "error", errorCode: "OIDC_LOGIN_INIT_FAIL", httpStatus: 500, summary: err.message || "Erreur initialisation SSO", endpoint: "GET /auth/sso/login", recommendedAction: "Vérifier l'accessibilité de /.well-known/openid-configuration sur sso_issuer_url." });
console.error("Erreur GET /auth/sso/login:", err); return res.status(500).json({ error: err.message || "Erreur initialisation SSO" }); } });
router.get("/sso/callback", async (req, res) => { try { const code = String(req.query.code || ""); const stateData = verifyOAuthState(String(req.query.state || "")); if (!code || !stateData?.tenantId) return res.status(400).json({ error: "Paramètres SSO invalides ou expirés" }); const { rows: tRows } = await db.query("SELECT id, name, auth_mode, allowed_email_domains, sso_issuer_url, sso_client_id, sso_client_secret, sso_authorize_url, sso_token_url, sso_userinfo_url FROM tenants WHERE id = $1 LIMIT 1", [stateData.tenantId]); const tenant = tRows[0]; if (!tenant || tenant.auth_mode !== "sso") return res.status(403).json({ error: "Tenant SSO invalide" }); const oidc = await resolveOidcEndpoints(tenant); const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: getPublicApiUrl(req) + "/auth/sso/callback", client_id: tenant.sso_client_id }); if (tenant.sso_client_secret) body.set("client_secret", tenant.sso_client_secret); const tResp = await fetch(oidc.token_endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString() }); if (!tResp.ok) {
  await logProviderError({ tenantId: tenant.id, category: "sso_auth", severity: "error", errorCode: "OIDC_TOKEN_EXCHANGE_FAIL", httpStatus: tResp.status, summary: `Échec échange authorization_code sur token_endpoint (HTTP ${tResp.status}).`, endpoint: "GET /auth/sso/callback", recommendedAction: "Vérifier sso_client_secret, redirect_uri et les permissions de l'application OIDC." });
  return res.status(401).json({ error: "Échec échange jeton OIDC" });
} const tokens = await tResp.json(); let claims = decodeJwtPayload(tokens.id_token) || {}; if ((!claims.email || !claims.sub) && oidc.userinfo_endpoint && tokens.access_token) { const uResp = await fetch(oidc.userinfo_endpoint, { headers: { Authorization: "Bearer " + tokens.access_token } }); if (uResp.ok) claims = { ...claims, ...(await uResp.json()) }; } const nowSec = Math.floor(Date.now() / 1000);
if (claims.exp && Number(claims.exp) < nowSec - 60) {
  await logProviderError({ tenantId: tenant.id, category: "sso_auth", severity: "warning", errorCode: "OIDC_ID_TOKEN_EXPIRED", httpStatus: 401, summary: "ID token OIDC expiré lors du callback.", endpoint: "GET /auth/sso/callback", recommendedAction: "Vérifier la synchronisation NTP et la durée de validité des jetons côté IdP." });
  return res.status(401).json({ error: "Jeton OIDC expiré" });
}
const audList = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
if (audList.length > 0 && !audList.includes(tenant.sso_client_id)) {
  await logProviderError({ tenantId: tenant.id, category: "sso_auth", severity: "error", errorCode: "OIDC_AUDIENCE_MISMATCH", httpStatus: 401, summary: "L'audience (aud) de l'ID token ne correspond pas au sso_client_id configuré.", endpoint: "GET /auth/sso/callback", recommendedAction: "Comparer l'Application (client) ID dans l'IdP et dans Paramètres > SSO du tenant." });
  return res.status(401).json({ error: "Audience OIDC invalide" });
}
const subjectId = String(claims.sub || "").trim(); const email = String(claims.email || claims.preferred_username || claims.upn || "").trim().toLowerCase(); const fullName = String(claims.name || ((claims.given_name || "") + " " + (claims.family_name || ""))).trim() || email; if (!subjectId || !email.includes("@")) return res.status(401).json({ error: "Identité SSO incomplète" }); const domain = email.split("@")[1]; if (Array.isArray(tenant.allowed_email_domains) && tenant.allowed_email_domains.length > 0 && !tenant.allowed_email_domains.includes(domain)) { return res.status(403).json({ error: "Domaine email non autorisé" }); } const { rows: uRows } = await withTenantClient(tenant.id, (client) => client.query("INSERT INTO users (tenant_id, sso_subject_id, email, full_name, auth_provider, is_active, last_login_at) VALUES ($1, $2, $3, $4, 'sso', TRUE, NOW()) ON CONFLICT (tenant_id, sso_subject_id) DO UPDATE SET email = EXCLUDED.email, full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), users.full_name), last_login_at = NOW() RETURNING id, email, full_name, role, is_active", [tenant.id, subjectId, email, fullName])); const user = uRows[0]; if (!user || !user.is_active) return res.status(403).json({ error: "Compte désactivé" }); const session = await createUserSession({ tenantId: tenant.id, userId: user.id, authMethod: "sso" }); const targetUrl = new URL(sanitizeRedirectUri(stateData.redirectUri)); targetUrl.hash = "bob_token=" + encodeURIComponent(session.token); return res.redirect(targetUrl.toString()); } catch (err) { console.error("Erreur GET /auth/sso/callback:", err); return res.status(500).json({ error: "Erreur retour SSO" }); } });
router.get("/me", tenantAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    const tenantId = req.tenantId || req.tenant?.id;
    const userId = req.userId || req.user?.id;
    if (!tenantId) {
      return res.status(401).json({ error: "Contexte tenant manquant" });
    }
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);

    let userRow = req.user || null;
    if (userId) {
      const { rows } = await client.query(
        "SELECT id, tenant_id, email, full_name, role, auth_provider, is_active, last_login_at FROM users WHERE id = $1 LIMIT 1",
        [userId]
      );
      if (!rows[0] || !rows[0].is_active) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Utilisateur inactif ou introuvable" });
      }
      userRow = {
        id: rows[0].id,
        email: rows[0].email,
        fullName: rows[0].full_name,
        role: rows[0].role,
        tenantId: rows[0].tenant_id,
        authProvider: rows[0].auth_provider,
        lastLoginAt: rows[0].last_login_at
      };
    }

    const { rows: customDomains } = await client.query(
      "SELECT id, code, label, description, active FROM tenant_domains WHERE tenant_id = $1 AND active = true ORDER BY code",
      [req.tenant.id]
    ).catch(() => ({ rows: [] }));

    await client.query("COMMIT");
    return res.json({
      tenant: req.tenant,
      authType: req.authType,
      role: req.apiKeyRole,
      user: userRow,
      customDomains
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /auth/me:", err);
    return res.status(500).json({ error: "Erreur lecture profil session" });
  } finally {
    client.release();
  }
});
router.post("/logout", async (req, res) => {
  try {
    const h = req.headers.authorization || "";
    const tok = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    if (tok.startsWith("bob" + "_sess_")) {
      const hash = sha256(tok);
      const { rows } = await db.query(
        "SELECT tenant_id FROM user_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW() LIMIT 1",
        [hash]
      );
      if (rows[0]?.tenant_id) {
        await withTenantClient(rows[0].tenant_id, (client) =>
          client.query("UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL", [hash])
        );
      }
    }
  } catch (_) {}
  res.json({ status: "ok" });
});

router.get("/tenant-config", tenantAuth, async (req, res) => {
  try {
    const role = req.user?.role || req.apiKeyRole || "";
    if (role && !["admin", "admin_rh", "owner"].includes(String(role).toLowerCase())) return res.status(403).json({ error: "Droits administrateur requis" });
    const { rows } = await withTenantClient(req.tenant.id, (client) => client.query(
      "SELECT id, name, slug, auth_mode, allowed_email_domains, sso_provider, sso_issuer_url, sso_client_id, COALESCE(use_shared_base, true) AS use_shared_base, (sso_client_secret IS NOT NULL AND sso_client_secret <> '') AS has_client_secret FROM tenants WHERE id = $1 LIMIT 1",
      [req.tenant.id]
    ));
    if (!rows[0]) return res.status(404).json({ error: "Tenant introuvable" });
    return res.json({ tenant: rows[0] });
  } catch (err) {
    console.error("Erreur GET /auth/tenant-config:", err);
    return res.status(500).json({ error: "Erreur lecture configuration SSO" });
  }
});

router.put("/tenant-config", tenantAuth, async (req, res) => {
  try {
    const role = req.user?.role || req.apiKeyRole || "";
    if (role && !["admin", "admin_rh", "owner"].includes(String(role).toLowerCase())) return res.status(403).json({ error: "Droits administrateur requis" });
    const authMode = req.body?.auth_mode === "sso" ? "sso" : "local_email";
    const ssoProvider = String(req.body?.sso_provider || "microsoft_entra").trim() || "oidc";
    const ssoIssuerUrl = String(req.body?.sso_issuer_url || "").trim() || null;
    const ssoClientId = String(req.body?.sso_client_id || "").trim() || null;
    const ssoClientSecret = String(req.body?.sso_client_secret || "").trim();
    const rawDomains = Array.isArray(req.body?.allowed_email_domains)
      ? req.body.allowed_email_domains
      : String(req.body?.allowed_email_domains || "").split(",");
    const domains = rawDomains.map((d) => String(d).trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
    const useSharedBase = typeof req.body?.use_shared_base === "boolean" ? req.body.use_shared_base : true;

    if (authMode === "sso" && (!ssoIssuerUrl || !ssoClientId)) {
      return res.status(400).json({ error: "sso_issuer_url et sso_client_id sont requis en mode SSO." });
    }

    const params = [authMode, domains, ssoProvider, ssoIssuerUrl, ssoClientId, useSharedBase, req.tenant.id];
    let sql = "UPDATE tenants SET auth_mode = $1, allowed_email_domains = $2, sso_provider = $3, sso_issuer_url = $4, sso_client_id = $5, use_shared_base = $6";
    if (ssoClientSecret) {
      params.push(ssoClientSecret);
      sql += ", sso_client_secret = $" + params.length;
    }
    sql += " WHERE id = $7 RETURNING id, name, slug, auth_mode, allowed_email_domains, sso_provider, sso_issuer_url, sso_client_id, COALESCE(use_shared_base, true) AS use_shared_base, (sso_client_secret IS NOT NULL AND sso_client_secret <> '') AS has_client_secret";

    const { rows } = await withTenantClient(req.tenant.id, (client) => client.query(sql, params));
    return res.json({ status: "ok", tenant: rows[0] });
  } catch (err) {
    console.error("Erreur PUT /auth/tenant-config:", err);
    return res.status(500).json({ error: "Erreur sauvegarde configuration SSO" });
  }
});


function canManageLocalUsers(req) {
  const role = String(req.user?.role || req.apiKeyRole || "").toLowerCase();
  return req.apiKeyRole === "admin" || ADMIN_USER_ROLES.has(role) || ["admin", "owner"].includes(role);
}

router.get("/local-users", tenantAuth, async (req, res) => {
  try {
    if (!canManageLocalUsers(req)) {
      return res.status(403).json({ error: "Droits administrateur requis" });
    }
    const tenantId = req.tenantId || req.tenant?.id;
    const { rows } = await withTenantClient(tenantId, (client) => client.query(
      "SELECT id, tenant_id, email, full_name, role, auth_provider, is_active, last_login_at, created_at FROM users WHERE tenant_id = $1 AND COALESCE(auth_provider, 'local_email') = 'local_email' ORDER BY created_at DESC, email ASC",
      [tenantId]
    ));
    return res.json({ users: rows });
  } catch (err) {
    console.error("Erreur GET /auth/local-users:", err);
    return res.status(500).json({ error: "Erreur chargement utilisateurs locaux" });
  }
});

router.post("/local-users", tenantAuth, async (req, res) => {
  try {
    if (!canManageLocalUsers(req)) {
      return res.status(403).json({ error: "Droits administrateur requis" });
    }
    const tenantId = req.tenantId || req.tenant?.id;
    const email = String(req.body?.email || "").trim().toLowerCase();
    const fullName = String(req.body?.fullName ?? req.body?.full_name ?? "").trim();
    const role = String(req.body?.role || "employee").trim();
    const password = String(req.body?.password || "");

    if (!email || !email.includes("@")) {
      return res.status(400).json({ error: "Adresse email valide requise" });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: "Mot de passe de 8 caractères minimum requis" });
    }

    const passwordHash = hashPassword(password);
    const created = await withTenantClient(tenantId, async (client) => {
      const { rows: existing } = await client.query(
        "SELECT id FROM users WHERE tenant_id = $1 AND LOWER(email) = $2 LIMIT 1",
        [tenantId, email]
      );
      if (existing.length > 0) return { conflict: true };
      const { rows } = await client.query(
        "INSERT INTO users (tenant_id, email, full_name, role, auth_provider, password_hash, is_active) VALUES ($1, $2, $3, $4, 'local_email', $5, TRUE) RETURNING id, tenant_id, email, full_name, role, auth_provider, is_active, last_login_at, created_at",
        [tenantId, email, fullName || email.split("@")[0], role || "employee", passwordHash]
      );
      return { user: rows[0] };
    });
    if (created.conflict) {
      return res.status(409).json({ error: "Un utilisateur avec cet email existe déjà" });
    }
    const rows = [created.user];
    return res.status(201).json({ user: rows[0] });
  } catch (err) {
    console.error("Erreur POST /auth/local-users:", err);
    return res.status(500).json({ error: "Erreur création utilisateur local" });
  }
});

router.patch("/local-users/:userId", tenantAuth, async (req, res) => {
  if (!UUID_V4_REGEX.test(String(req.params.userId || "").trim())) {
    return res.status(400).json({ status: "error", message: "Identifiant utilisateur invalide." });
  }
  try {
    if (!canManageLocalUsers(req)) {
      return res.status(403).json({ error: "Droits administrateur requis" });
    }
    const tenantId = req.tenantId || req.tenant?.id;
    const userId = String(req.params.userId || "").trim();
    const updates = [];
    const params = [tenantId, userId];

    if (typeof req.body?.is_active === "boolean") {
      params.push(req.body.is_active);
      updates.push(`is_active = $${params.length}`);
    } else if (typeof req.body?.isActive === "boolean") {
      params.push(req.body.isActive);
      updates.push(`is_active = $${params.length}`);
    }

    if (typeof req.body?.role === "string" && req.body.role.trim()) {
      params.push(req.body.role.trim());
      updates.push(`role = $${params.length}`);
    }

    if (typeof req.body?.fullName === "string" || typeof req.body?.full_name === "string") {
      const nameVal = String(req.body.fullName ?? req.body.full_name).trim();
      params.push(nameVal);
      updates.push(`full_name = $${params.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: "Aucune modification fournie" });
    }

    const { rows } = await withTenantClient(tenantId, (client) => client.query(
      `UPDATE users SET ${updates.join(", ")} WHERE tenant_id = $1 AND id = $2 RETURNING id, tenant_id, email, full_name, role, auth_provider, is_active, last_login_at, created_at`,
      params
    ));
    if (!rows[0]) {
      return res.status(404).json({ error: "Utilisateur introuvable" });
    }
    return res.json({ user: rows[0] });
  } catch (err) {
    console.error("Erreur PATCH /auth/local-users/:userId:", err);
    return res.status(500).json({ error: "Erreur mise à jour utilisateur" });
  }
});

router.post("/local-users/:userId/reset-password", tenantAuth, async (req, res) => {
  if (!UUID_V4_REGEX.test(String(req.params.userId || "").trim())) {
    return res.status(400).json({ status: "error", message: "Identifiant utilisateur invalide." });
  }
  try {
    if (!canManageLocalUsers(req)) {
      return res.status(403).json({ error: "Droits administrateur requis" });
    }
    const tenantId = req.tenantId || req.tenant?.id;
    const userId = String(req.params.userId || "").trim();
    const newPassword = String(req.body?.password || "");
    if (newPassword.length < 8) {
      return res.status(400).json({ error: "Nouveau mot de passe de 8 caractères minimum requis" });
    }
    const passwordHash = hashPassword(newPassword);
    const rows = await withTenantClient(tenantId, async (client) => {
      const r = await client.query(
        "UPDATE users SET password_hash = $3 WHERE tenant_id = $1 AND id = $2 RETURNING id, email",
        [tenantId, userId, passwordHash]
      );
      if (r.rows[0]) {
        await client.query(
          "UPDATE user_sessions SET revoked_at = NOW() WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL",
          [tenantId, userId]
        );
      }
      return r.rows;
    });
    if (!rows[0]) {
      return res.status(404).json({ error: "Utilisateur introuvable" });
    }
    return res.json({ status: "ok", user: rows[0] });
  } catch (err) {
    console.error("Erreur POST /auth/local-users/:userId/reset-password:", err);
    return res.status(500).json({ error: "Erreur réinitialisation mot de passe" });
  }
});

module.exports = router;
