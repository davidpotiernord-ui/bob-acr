const crypto = require("crypto");
const db = require("./db");
const SESSION_TTL_HOURS = Number(process.env.SESSION_TTL_HOURS || 12);
const STATE_SECRET = process.env.AUTH_SESSION_SECRET || process.env.API_KEY_PEPPER || "bob-dev-secret-change-me";
const ADMIN_USER_ROLES = new Set(["admin_rh", "admin_dpo", "admin_rssi", "super_admin"]);
function sha256(v) { return crypto.createHash("sha256").update(v).digest("hex"); }
function hashPassword(pwd) { const s = crypto.randomBytes(16).toString("hex"); return s + ":" + crypto.scryptSync(pwd, s, 64).toString("hex"); }
function verifyPassword(pwd, stored) { if (!stored || !stored.includes(":")) return false; const [s, hex] = stored.split(":"); const d = crypto.scryptSync(pwd, s, 64); const b = Buffer.from(hex, "hex"); return d.length === b.length && crypto.timingSafeEqual(d, b); }
function signOAuthState(payload) { const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 600000 })).toString("base64url"); const sig = crypto.createHmac("sha256", STATE_SECRET).update(body).digest("base64url"); return body + "." + sig; }
function verifyOAuthState(token) { if (!token || !token.includes(".")) return null; const [body, sig] = token.split("."); const expSig = crypto.createHmac("sha256", STATE_SECRET).update(body).digest("base64url"); if (sig.length !== expSig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expSig))) return null; const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); return data.exp && Date.now() <= data.exp ? data : null; }
function decodeJwtPayload(jwt) { if (!jwt || typeof jwt !== "string") return null; const p = jwt.split("."); if (p.length < 2) return null; try { return JSON.parse(Buffer.from(p[1], "base64url").toString("utf8")); } catch { return null; } }
async function resolveOidcEndpoints(tenant) { if (tenant.sso_authorize_url && tenant.sso_token_url) return { authorization_endpoint: tenant.sso_authorize_url, token_endpoint: tenant.sso_token_url, userinfo_endpoint: tenant.sso_userinfo_url || null }; if (!tenant.sso_issuer_url) throw new Error("Configuration OIDC incomplete"); const r = await fetch(tenant.sso_issuer_url.replace(/\/$/, "") + "/.well-known/openid-configuration"); if (!r.ok) throw new Error("Lecture OIDC impossible"); return r.json(); }
async function createUserSession({ tenantId, userId, authMethod }) {
  const rawToken = "bob_sess_" + crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600000);
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [String(tenantId)]);
    await client.query(
      "INSERT INTO user_sessions (tenant_id, user_id, token_hash, auth_method, expires_at) VALUES ($1, $2, $3, $4, $5)",
      [tenantId, userId, sha256(rawToken), authMethod, expiresAt]
    );
    await client.query("COMMIT");
    return { token: rawToken, expiresAt: expiresAt.toISOString() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
async function findTenantByEmailDomain(email) { const domain = String(email || "").trim().toLowerCase().split("@")[1]; if (!domain) return null; const { rows } = await db.query("SELECT id, name, slug, auth_mode, sso_provider, allowed_email_domains FROM tenants WHERE $1 = ANY(allowed_email_domains) LIMIT 1", [domain]); return rows[0] || null; }
module.exports = { ADMIN_USER_ROLES, sha256, hashPassword, verifyPassword, signOAuthState, verifyOAuthState, decodeJwtPayload, resolveOidcEndpoints, createUserSession, findTenantByEmailDomain };