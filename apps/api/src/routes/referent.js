const express = require("express");
const crypto = require("crypto");
const db = require("../services/db");
const tenantAuth = require("../middleware/tenantAuth");

const router = express.Router();
const ALLOWED_SCOPES = ["socle_ri", "rgpd", "cyber", "sapin_ii", "lcb_ft"];
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let schemaPromise = null;
function ensureReferentAndPushSchema() {
  if (!schemaPromise) {
    schemaPromise = db.pool.query(`
      CREATE TABLE IF NOT EXISTS tenant_referents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL,
        role VARCHAR(40) NOT NULL DEFAULT 'referent_metier',
        access_level VARCHAR(25) NOT NULL DEFAULT 'read_write',
        scopes TEXT[] NOT NULL DEFAULT ARRAY['socle_ri']::TEXT[],
        access_token VARCHAR(96),
        access_token_hash VARCHAR(64),
        access_token_expires_at TIMESTAMPTZ,
        access_token_revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token VARCHAR(96);
      ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token_hash VARCHAR(64);
      ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token_expires_at TIMESTAMPTZ;
      ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token_revoked_at TIMESTAMPTZ;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_referents_token ON tenant_referents (access_token) WHERE access_token IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_referents_token_hash ON tenant_referents (access_token_hash) WHERE access_token_hash IS NOT NULL;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS module_code VARCHAR(40) DEFAULT 'socle_ri';
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS module_code VARCHAR(40) DEFAULT 'socle_ri';
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS question_topic TEXT;
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS unanswered_flag BOOLEAN DEFAULT false;
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS was_escalated BOOLEAN DEFAULT false;
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS referent_answer TEXT;
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS referent_answer_sha256 VARCHAR(64);
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS answered_by_role VARCHAR(40);
      ALTER TABLE query_logs ADD COLUMN IF NOT EXISTS answered_at TIMESTAMPTZ;
      CREATE TABLE IF NOT EXISTS referent_pushes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        referent_id UUID REFERENCES tenant_referents(id) ON DELETE SET NULL,
        referent_name TEXT NOT NULL,
        module_code VARCHAR(40) NOT NULL DEFAULT 'socle_ri',
        push_type VARCHAR(25) NOT NULL DEFAULT 'acknowledgment',
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        document_id UUID,
        options_json JSONB NOT NULL DEFAULT '[]'::JSONB,
        correct_option TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS referent_push_files (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        referent_id UUID REFERENCES tenant_referents(id) ON DELETE SET NULL,
        filename TEXT NOT NULL,
        mime_type VARCHAR(120) NOT NULL,
        size_bytes INTEGER NOT NULL,
        content BYTEA NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE referent_pushes ADD COLUMN IF NOT EXISTS file_id UUID REFERENCES referent_push_files(id) ON DELETE SET NULL;
      CREATE TABLE IF NOT EXISTS referent_push_responses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        push_id UUID NOT NULL REFERENCES referent_pushes(id) ON DELETE CASCADE,
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        user_identifier TEXT NOT NULL,
        selected_option TEXT,
        free_text TEXT,
        is_correct BOOLEAN,
        sha256_proof VARCHAR(64) NOT NULL,
        responded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_referent_push_responses_unique ON referent_push_responses (push_id, LOWER(user_identifier));
    `).catch((err) => { console.error("Migration referent/push:", err.message); schemaPromise = null; });
  }
  return schemaPromise;
}

async function referentTokenAuth(req, res, next) {
  await ensureReferentAndPushSchema();
  const rawToken = (typeof req.headers["x-referent-token"] === "string" && req.headers["x-referent-token"].trim()) || (typeof req.query.token === "string" && req.query.token.trim()) || "";
  if (!rawToken) return res.status(401).json({ status: "error", message: "Jeton référent requis." });
  try {
    const tokenHash = crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
    const authClient = await db.pool.connect();
    let rows = [];
    try {
      await authClient.query("BEGIN");
      await authClient.query("SELECT set_config('app.provider_mode', 'on', true)");
      const resAuth = await authClient.query(
        `SELECT r.id, r.tenant_id, r.full_name, r.email, r.role, r.access_level, r.scopes,
                r.access_token_expires_at, r.access_token_revoked_at, t.name AS tenant_name
         FROM tenant_referents r
         JOIN tenants t ON t.id = r.tenant_id
         WHERE r.access_token_hash = $1
         LIMIT 1`,
        [tokenHash]
      );
      await authClient.query("COMMIT");
      rows = resAuth.rows;
    } catch (e) {
      await authClient.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      authClient.release();
    }
    if (!rows.length) return res.status(401).json({ status: "error", message: "Lien référent invalide." });
    if (rows[0].access_token_revoked_at) {
      return res.status(401).json({ status: "error", message: "Lien référent révoqué." });
    }
    if (rows[0].access_token_expires_at && new Date(rows[0].access_token_expires_at) <= new Date()) {
      return res.status(401).json({ status: "error", message: "Lien référent expiré." });
    }
    const row = rows[0];
    const { rows: domRows } = await (async () => {
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [String(row.tenant_id)]);
        const res = await client.query("SELECT code FROM tenant_domains WHERE tenant_id = $1 AND active = true", [row.tenant_id]);
        await client.query("COMMIT");
        return res;
      } catch (_) {
        await client.query("ROLLBACK").catch(() => {});
        return { rows: [] };
      } finally {
        client.release();
      }
    })();
    const customCodes = domRows.map((d) => d.code).filter(Boolean);
    const validScopes = Array.from(new Set([...ALLOWED_SCOPES, ...customCodes]));
    const allScopes = row.role === "admin_conformite" || row.role === "auditeur_lecture";
    const rawScopes = Array.isArray(row.scopes) && row.scopes.length
      ? row.scopes.filter((s) => validScopes.includes(s))
      : ["socle_ri"];
    const scopes = allScopes ? validScopes : (rawScopes.length ? rawScopes : ["socle_ri"]);
    req.validScopes = validScopes;
    req.tenant = { id: row.tenant_id, name: row.tenant_name };
    req.referent = {
      id: row.id, name: row.full_name, email: row.email, role: row.role, accessLevel: row.access_level, scopes,
      canWrite: row.role !== "auditeur_lecture" && (row.access_level === "read_write" || row.access_level === "read_write_push"),
      canPush: row.role !== "auditeur_lecture" && row.access_level === "read_write_push"
    };
    return next();
  } catch (err) {
    return res.status(500).json({ status: "error", message: "Erreur auth référent." });
  }
}

router.get("/referent/me", referentTokenAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const scopes = req.referent.scopes;
    const docsRes = await client.query("SELECT id, title, module_code, version, status, requires_acknowledgment, created_at FROM documents WHERE tenant_id = $1 AND COALESCE(module_code, 'socle_ri') = ANY($2::TEXT[]) ORDER BY created_at DESC", [req.tenant.id, scopes]);
    const acksRes = await client.query(`
      WITH doc_acks AS (
        SELECT
          a.id,
          a.document_id,
          COALESCE(u.full_name, u.email, a.user_id::text) AS user_identifier,
          LOWER(COALESCE(u.email, a.user_id::text)) AS norm_user,
          u.department,
          a.acknowledged_at,
          d.title AS document_title,
          COALESCE(d.module_code, 'socle_ri') AS module_code
        FROM acknowledgments a
        LEFT JOIN users u ON u.id = a.user_id
        LEFT JOIN documents d ON d.id = a.document_id
        WHERE a.tenant_id = $1
          AND COALESCE(d.module_code, 'socle_ri') = ANY($2::TEXT[])
      ),
      push_acks AS (
        SELECT
          r.id,
          COALESCE(r.document_id, p.document_id) AS document_id,
          COALESCE(u.full_name, u.email, r.user_identifier) AS user_identifier,
          LOWER(COALESCE(u.email, r.user_identifier)) AS norm_user,
          u.department,
          r.responded_at AS acknowledged_at,
          COALESCE(d.title, f.filename, p.title) AS document_title,
          COALESCE(p.module_code, d.module_code, 'socle_ri') AS module_code
        FROM referent_push_responses r
        JOIN referent_pushes p ON p.id = r.push_id
        LEFT JOIN documents d ON d.id = COALESCE(r.document_id, p.document_id)
        LEFT JOIN referent_push_files f ON f.id = p.file_id
        LEFT JOIN users u ON u.tenant_id = r.tenant_id AND LOWER(u.email) = LOWER(r.user_identifier)
        WHERE r.tenant_id = $1
          AND COALESCE(p.module_code, d.module_code, 'socle_ri') = ANY($2::TEXT[])
          AND (r.acknowledged = true OR p.push_type = 'acknowledgment')
      ),
      combined AS (
        SELECT id, document_id, user_identifier, norm_user, department, acknowledged_at, document_title, module_code, 1 AS prio FROM doc_acks
        UNION ALL
        SELECT id, document_id, user_identifier, norm_user, department, acknowledged_at, document_title, module_code, 2 AS prio FROM push_acks
      )
      SELECT DISTINCT ON (COALESCE(document_id::text, id::text), norm_user)
        id,
        document_id,
        user_identifier,
        department,
        acknowledged_at,
        document_title,
        module_code
      FROM combined
      ORDER BY COALESCE(document_id::text, id::text), norm_user, prio ASC, acknowledged_at DESC
    `, [req.tenant.id, scopes]);
    acksRes.rows.sort((a, b) => new Date(b.acknowledged_at) - new Date(a.acknowledged_at));
    acksRes.rows.splice(200);
    const escsRes = await client.query("SELECT id, channel, COALESCE(module_code, 'socle_ri') AS module_code, question_topic, confidence_score, unanswered_flag, was_escalated, referent_answer, referent_answer_sha256, answered_by_role, answered_at, created_at FROM query_logs WHERE tenant_id = $1 AND (unanswered_flag = true OR was_escalated = true) AND COALESCE(module_code, 'socle_ri') = ANY($2::TEXT[]) ORDER BY created_at DESC LIMIT 100", [req.tenant.id, scopes]);
    const pushesRes = await client.query("SELECT p.id, p.module_code, p.push_type, p.title, p.body, p.document_id, p.options_json, p.correct_option, p.referent_name, p.created_at, COUNT(r.id)::int AS total_responses, COUNT(r.id) FILTER (WHERE r.is_correct = true)::int AS correct_responses, COUNT(r.id) FILTER (WHERE r.is_correct = false)::int AS wrong_responses FROM referent_pushes p LEFT JOIN referent_push_responses r ON r.push_id = p.id WHERE p.tenant_id = $1 AND p.module_code = ANY($2::TEXT[]) GROUP BY p.id ORDER BY p.created_at DESC LIMIT 50", [req.tenant.id, scopes]);
    const pushResponsesRes = await client.query("SELECT r.id, r.push_id, r.user_identifier, r.selected_option, r.free_text, r.is_correct, r.sha256_proof, r.responded_at, p.title AS push_title, p.push_type, p.module_code, p.referent_name FROM referent_push_responses r JOIN referent_pushes p ON p.id = r.push_id WHERE p.tenant_id = $1 AND p.module_code = ANY($2::TEXT[]) ORDER BY r.responded_at DESC LIMIT 100", [req.tenant.id, scopes]);
    await client.query("COMMIT");
    return res.json({ status: "ok", tenant: req.tenant, referent: req.referent, documents: docsRes.rows, acknowledgments: acksRes.rows, escalations: escsRes.rows, pushes: pushesRes.rows, push_responses: pushResponsesRes.rows });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur /referent/me:", err.message); return res.status(500).json({ status: "error", message: "Erreur chargement espace référent." });
  } finally { client.release(); }
});


const ALLOWED_UPLOAD_EXTS = new Set([
  ".pdf", ".doc", ".docx", ".odt", ".txt",
  ".xls", ".xlsx", ".ods", ".ppt", ".pptx",
  ".png", ".jpg", ".jpeg", ".webp"
]);
const ALLOWED_UPLOAD_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
  "text/plain",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/octet-stream"
]);

router.post(
  "/referent/files",
  referentTokenAuth,
  express.raw({ type: "*/*", limit: "10mb" }),
  async (req, res) => {
    if (!req.referent.canPush) {
      return res.status(403).json({ status: "error", message: "Droits de diffusion insuffisants." });
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) {
      return res.status(400).json({ status: "error", message: "Fichier vide ou manquant." });
    }
    if (buf.length > 10 * 1024 * 1024) {
      return res.status(413).json({ status: "error", message: "Fichier trop volumineux (max 10 Mo)." });
    }
    let rawName = String(req.headers["x-file-name"] || "document.pdf");
    try { rawName = decodeURIComponent(rawName); } catch {}
    const cleanName = rawName.replace(/[\\/\r\n\0<>:"|?*]+/g, "_").trim().slice(0, 180) || "document.pdf";
    const dotIdx = cleanName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? cleanName.slice(dotIdx).toLowerCase() : "";
    const mime = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim().toLowerCase();

    if (!ALLOWED_UPLOAD_EXTS.has(ext) || !ALLOWED_UPLOAD_MIMES.has(mime)) {
      return res.status(400).json({ status: "error", message: "Format de fichier non autorisé (PDF, Word, Excel, PowerPoint, images uniquement)." });
    }

    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
      const ins = await client.query(
        `INSERT INTO referent_push_files (tenant_id, referent_id, filename, mime_type, size_bytes, content)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, filename, mime_type, size_bytes, created_at`,
        [req.tenant.id, req.referent.id, cleanName, mime, buf.length, buf]
      );
      await client.query("COMMIT");
      const f = ins.rows[0];
      return res.status(201).json({
        status: "ok",
        file: { ...f, file_url: `/api/widget/files/${f.id}` }
      });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Erreur POST /referent/files:", err.message);
      return res.status(500).json({ status: "error", message: "Erreur enregistrement du fichier." });
    } finally {
      client.release();
    }
  }
);

router.get("/widget/files/:fileId", async (req, res) => {
  await ensureReferentAndPushSchema();
  const { fileId } = req.params;
  if (!UUID_REGEX.test(fileId)) {
    return res.status(400).send("Identifiant fichier invalide.");
  }
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.provider_mode', 'on', true)");
    const r = await client.query(
      "SELECT filename, mime_type, content FROM referent_push_files WHERE id = $1 LIMIT 1",
      [fileId]
    );
    await client.query("COMMIT");
    if (!r.rows.length) return res.status(404).send("Fichier introuvable.");
    const f = r.rows[0];
    const safeDispName = String(f.filename || "document").replace(/["\\\r\n]/g, "_");
    res.setHeader("Content-Type", f.mime_type || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeDispName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    return res.send(f.content);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /widget/files/:fileId:", err.message);
    return res.status(500).send("Erreur téléchargement.");
  } finally {
    client.release();
  }
});

router.post("/referent/pushes", referentTokenAuth, async (req, res) => {
  if (!req.referent.canPush) {
    return res.status(403).json({ status: "error", message: "Droits de diffusion insuffisants pour ce référent." });
  }
  const { moduleCode, module_code, pushType, title, body, documentId, fileId, file_id, questionPrompt, question_prompt, options, correctOption } = req.body || {};
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  const cleanBody = typeof body === "string" ? body.trim() : "";
  if (!cleanTitle || !cleanBody) {
    return res.status(400).json({ status: "error", message: "Titre et message obligatoires." });
  }
  const rawModule = typeof moduleCode === "string" && moduleCode.trim()
    ? moduleCode.trim()
    : (typeof module_code === "string" && module_code.trim() ? module_code.trim() : "");
  const allowedForPush = Array.isArray(req.validScopes) ? req.validScopes : ALLOWED_SCOPES;
  const referentScopes = Array.isArray(req.referent.scopes) ? req.referent.scopes : [];
  if (!rawModule || !allowedForPush.includes(rawModule) || !referentScopes.includes(rawModule)) {
    return res.status(403).json({ status: "error", message: "Périmètre (scope) non autorisé pour ce référent sur ce module." });
  }
  const scope = rawModule;
  const type = ["acknowledgment", "quiz", "flash"].includes(pushType) ? pushType : "flash";
  const safeDocId = typeof documentId === "string" && UUID_REGEX.test(documentId) ? documentId : null;
  const rawFileId = typeof fileId === "string" ? fileId : (typeof file_id === "string" ? file_id : "");
  const safeFileId = UUID_REGEX.test(rawFileId) ? rawFileId : null;
  const rawQuestion = typeof questionPrompt === "string" ? questionPrompt : (typeof question_prompt === "string" ? question_prompt : "");
  const cleanQuestion = rawQuestion.trim() ? rawQuestion.trim() : null;
  const cleanOptions = Array.isArray(options) ? options.map((o) => String(o).trim()).filter(Boolean) : [];
  const cleanCorrect = typeof correctOption === "string" && correctOption.trim() ? correctOption.trim() : null;

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const ins = await client.query(
      `INSERT INTO referent_pushes
         (tenant_id, referent_id, referent_name, module_code, push_type, title, body, document_id, file_id, question_prompt, options_json, correct_option, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, true)
       RETURNING id, module_code, push_type, title, body, document_id, file_id, question_prompt, options_json, correct_option, referent_name, created_at`,
      [req.tenant.id, req.referent.id, req.referent.name, scope, type, cleanTitle, cleanBody, safeDocId, safeFileId, cleanQuestion, JSON.stringify(cleanOptions), cleanCorrect]
    );
    await client.query("COMMIT");
    return res.status(201).json({ status: "ok", push: ins.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /referent/pushes:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur diffusion du push." });
  } finally {
    client.release();
  }
});

router.get("/referent/pushes/active", referentTokenAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const rows = await client.query(
      `SELECT id, module_code, push_type, title, body, document_id, options_json, referent_name, created_at
       FROM referent_pushes
       WHERE tenant_id = $1 AND active = true AND module_code = ANY($2::TEXT[])
       ORDER BY created_at DESC LIMIT 20`,
      [req.tenant.id, req.referent.scopes]
    );
    await client.query("COMMIT");
    return res.json({ status: "ok", pushes: rows.rows });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /referent/pushes/active:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur chargement pushes actifs." });
  } finally {
    client.release();
  }
});


async function resolveWidgetTenant(req) {
  try {
    if (req.tenant && req.tenant.id) return req.tenant;
    const auth = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (bearer) {
      const hash = crypto.createHash("sha256").update(bearer).digest("hex");
      if (bearer.startsWith("bob_sess_")) {
        const sRes = await db.query(
          "SELECT t.id, t.name FROM user_sessions s JOIN tenants t ON t.id = s.tenant_id WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() LIMIT 1",
          [hash]
        ).catch(() => ({ rows: [] }));
        if (sRes.rows[0]) return sRes.rows[0];
      }
      const kRes = await db.query(
        "SELECT t.id, t.name FROM tenant_api_keys k JOIN tenants t ON t.id = k.tenant_id WHERE k.key_hash = $1 AND k.revoked_at IS NULL LIMIT 1",
        [hash]
      ).catch(() => ({ rows: [] }));
      if (kRes.rows[0]) return kRes.rows[0];
      const tRes = await db.query(
        "SELECT id, name FROM tenants WHERE api_key_hash = $1 LIMIT 1",
        [hash]
      ).catch(() => ({ rows: [] }));
      if (tRes.rows[0]) return tRes.rows[0];
    }
    if (process.env.ALLOW_DEV_WIDGET_FALLBACK === "true") {
      const fallback = await db.query("SELECT id, name FROM tenants WHERE id = '11111111-1111-1111-1111-111111111111' LIMIT 1");
      return fallback.rows[0] || null;
    }
    return null;
  } catch (err) {
    console.error("Erreur resolveWidgetTenant:", err.message);
    return null;
  }
}

router.get("/widget/pushes/pending", async (req, res) => {
  await ensureReferentAndPushSchema();
  const tenant = await resolveWidgetTenant(req);
  if (!tenant) return res.status(401).json({ unreadCount: 0, pushes: [] });

  const userEmail = String(req.query.user || "").trim().toLowerCase();
  if (!userEmail) {
    return res.status(400).json({ status: "error", message: "Paramètre user requis.", unreadCount: 0, pushes: [] });
  }
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenant.id]);
    const rows = await client.query(
      `SELECT p.id, p.module_code, p.push_type, p.title, p.body, p.document_id, p.file_id, p.question_prompt, p.options_json, p.referent_name, p.created_at,
              d.file_url, COALESCE(f.filename, d.title) AS document_title
       FROM referent_pushes p
       LEFT JOIN documents d ON d.id = p.document_id
       LEFT JOIN referent_push_files f ON f.id = p.file_id
       WHERE p.tenant_id = $1
         AND p.active = true
         AND NOT EXISTS (
           SELECT 1 FROM referent_push_responses r
           WHERE r.push_id = p.id AND LOWER(r.user_identifier) = $2
         )
       ORDER BY p.created_at DESC
       LIMIT 20`,
      [tenant.id, userEmail]
    );
    await client.query("COMMIT");
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
    const host = req.get("host");
    const enrichedPushes = rows.rows.map((row) => ({
      ...row,
      file_url: row.file_id && host ? `${proto}://${host}/api/widget/files/${row.file_id}` : row.file_url,
    }));
    return res.json({ unreadCount: enrichedPushes.length, pushes: enrichedPushes });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /widget/pushes/pending:", err.message);
    return res.status(500).json({ unreadCount: 0, pushes: [] });
  } finally {
    client.release();
  }
});

router.post("/widget/pushes/:pushId/respond", async (req, res) => {
  await ensureReferentAndPushSchema();
  const tenant = await resolveWidgetTenant(req);
  if (!tenant) {
    return res.status(401).json({ status: "error", message: "Tenant non identifié." });
  }

  const { pushId } = req.params;
  if (!UUID_REGEX.test(pushId)) {
    return res.status(400).json({ status: "error", message: "Identifiant push invalide." });
  }

  const {
    userIdentifier,
    selectedOption,
    freeText,
    documentId: bodyDocumentId,
    documentVersion: bodyDocumentVersion,
    acknowledgeDocument = true,
  } = req.body || {};

  const actor = String(userIdentifier || "").trim().toLowerCase();
  if (!actor) {
    return res.status(400).json({ status: "error", message: "Identifiant utilisateur (userIdentifier) requis." });
  }
  const chosen = typeof selectedOption === "string" && selectedOption.trim() ? selectedOption.trim() : null;
  const note = typeof freeText === "string" && freeText.trim() ? freeText.trim() : null;
  const shouldAcknowledge = Boolean(acknowledgeDocument);

  if (shouldAcknowledge && !chosen) {
    return res.status(400).json({
      status: "error",
      message: "Une option doit être sélectionnée pour valider l'émargement.",
    });
  }

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenant.id]);

    const pushRes = await client.query(
      `SELECT
         id,
         module_code,
         title,
         push_type,
         document_id,
         version_from,
         version_to,
         v1_to_v2_summary,
         question_prompt,
         options_json,
         correct_option,
         require_correct_answer
       FROM referent_pushes
       WHERE id = $1 AND tenant_id = $2
       LIMIT 1`,
      [pushId, tenant.id]
    );

    const push = pushRes.rows[0];
    if (!push) {
      await client.query("ROLLBACK");
      return res.status(404).json({ status: "error", message: "Push introuvable." });
    }

    const resolvedDocumentId =
      bodyDocumentId && UUID_REGEX.test(bodyDocumentId) ? bodyDocumentId : push.document_id || null;
    const resolvedVersion =
      typeof bodyDocumentVersion === "string" && bodyDocumentVersion.trim()
        ? bodyDocumentVersion.trim()
        : push.version_to || "V2";

    const hasQuestion = Boolean(push.correct_option) || push.push_type === "quiz";
    const isCorrect = hasQuestion && push.correct_option && chosen
      ? chosen.toLowerCase() === String(push.correct_option).trim().toLowerCase()
      : null;

    const respondedAt = new Date().toISOString();

    if (push.require_correct_answer && isCorrect === false) {
      const refRes = await client.query(
        `SELECT id, full_name, email, role, scopes
         FROM tenant_referents
         WHERE tenant_id = $1 AND ($2::text IS NULL OR $2::text = ANY(scopes))
         ORDER BY CASE WHEN role = 'referent_metier' THEN 0 ELSE 1 END, created_at ASC
         LIMIT 1`,
        [tenant.id, push.module_code || "socle_ri"]
      );
      const referent = refRes.rows[0] || null;

      const attemptSha256 = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            outcome: "failed_micro_question",
            tenantId: tenant.id,
            pushId: push.id,
            documentId: resolvedDocumentId,
            documentVersion: resolvedVersion,
            userIdentifier: actor,
            selectedOption: chosen,
            isCorrect: false,
            acknowledged: false,
            respondedAt,
          })
        )
        .digest("hex");

      const attemptIns = await client.query(
        `INSERT INTO referent_push_responses
           (
             push_id,
             tenant_id,
             document_id,
             document_version,
             v1_to_v2_summary_snapshot,
             question_prompt_snapshot,
             user_identifier,
             selected_option,
             free_text,
             is_correct,
             acknowledged,
             sha256_proof,
             responded_at
           )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, false, $10, $11::timestamptz)
         ON CONFLICT (push_id, LOWER(user_identifier))
         DO UPDATE SET
           document_id = COALESCE(EXCLUDED.document_id, referent_push_responses.document_id),
           document_version = EXCLUDED.document_version,
           v1_to_v2_summary_snapshot = COALESCE(EXCLUDED.v1_to_v2_summary_snapshot, referent_push_responses.v1_to_v2_summary_snapshot),
           question_prompt_snapshot = COALESCE(EXCLUDED.question_prompt_snapshot, referent_push_responses.question_prompt_snapshot),
           selected_option = EXCLUDED.selected_option,
           free_text = EXCLUDED.free_text,
           is_correct = false,
           acknowledged = false,
           sha256_proof = EXCLUDED.sha256_proof,
           responded_at = EXCLUDED.responded_at
         RETURNING id, push_id, document_id, document_version, user_identifier, selected_option, is_correct, acknowledged, sha256_proof, responded_at`,
        [
          push.id,
          tenant.id,
          resolvedDocumentId,
          resolvedVersion,
          push.v1_to_v2_summary || null,
          push.question_prompt || null,
          actor,
          chosen,
          note,
          attemptSha256,
          respondedAt,
        ]
      );

      await client.query("COMMIT");

      const refLabel = referent ? `${referent.full_name} (${referent.email})` : "du périmètre";
      return res.status(422).json({
        status: "error",
        code: "MICRO_QUESTION_FAILED",
        message: "Réponse incorrecte à la micro-question : l'émargement V2 reste bloqué tant que la règle n'est pas validée.",
        isCorrect: false,
        acknowledged: false,
        needsEscalationPrompt: true,
        escalationPrompt: `Souhaitez-vous que le référent ${refLabel} vous explique ?`,
        choices: [
          { id: "no_understood", label: "Non, j'ai compris", action: "retry_question" },
          { id: "yes_explain", label: "Oui, je souhaite des explications", action: "escalate_to_referent" },
        ],
        referent,
        attempt: attemptIns.rows[0],
      });
    }

    const canonicalPayload = JSON.stringify({
      tenantId: tenant.id,
      pushId: push.id,
      documentId: resolvedDocumentId,
      documentVersion: resolvedVersion,
      userIdentifier: actor,
      selectedOption: chosen,
      isCorrect,
      freeText: note || "",
      respondedAt,
    });

    const sha256Proof = crypto
      .createHash("sha256")
      .update(canonicalPayload)
      .digest("hex");

    const ins = await client.query(
      `INSERT INTO referent_push_responses
         (
           push_id,
           tenant_id,
           document_id,
           document_version,
           v1_to_v2_summary_snapshot,
           question_prompt_snapshot,
           user_identifier,
           selected_option,
           free_text,
           is_correct,
           acknowledged,
           sha256_proof,
           responded_at
         )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz)
       ON CONFLICT (push_id, LOWER(user_identifier))
       DO UPDATE SET
         document_id = COALESCE(EXCLUDED.document_id, referent_push_responses.document_id),
         document_version = EXCLUDED.document_version,
         v1_to_v2_summary_snapshot = COALESCE(EXCLUDED.v1_to_v2_summary_snapshot, referent_push_responses.v1_to_v2_summary_snapshot),
         question_prompt_snapshot = COALESCE(EXCLUDED.question_prompt_snapshot, referent_push_responses.question_prompt_snapshot),
         selected_option = EXCLUDED.selected_option,
         free_text = EXCLUDED.free_text,
         is_correct = EXCLUDED.is_correct,
         acknowledged = EXCLUDED.acknowledged,
         sha256_proof = EXCLUDED.sha256_proof,
         responded_at = EXCLUDED.responded_at
       RETURNING
         id,
         push_id,
         document_id,
         document_version,
         user_identifier,
         selected_option,
         is_correct,
         acknowledged,
         sha256_proof,
         responded_at`,
      [
        push.id,
        tenant.id,
        resolvedDocumentId,
        resolvedVersion,
        push.v1_to_v2_summary || null,
        push.question_prompt || null,
        actor,
        chosen,
        note,
        isCorrect,
        shouldAcknowledge,
        sha256Proof,
        respondedAt,
      ]
    );

    const savedResponse = ins.rows[0];
    let acknowledgmentId = null;

    if (shouldAcknowledge && resolvedDocumentId) {
      let resolvedUserId = UUID_REGEX.test(actor) ? actor : null;
      if (!resolvedUserId) {
        const uRes = await client.query(
          `SELECT id FROM users WHERE LOWER(email) = $1 AND tenant_id = $2 LIMIT 1`,
          [actor, tenant.id]
        ).catch(() => ({ rows: [] }));
        resolvedUserId = uRes.rows[0]?.id || null;
      }

      if (resolvedUserId) {
        const ackRes = await client.query(
          `INSERT INTO acknowledgments
             (
               tenant_id,
               document_id,
               user_id,
               document_version,
               push_id,
               push_response_id,
               sha256_proof,
               acknowledged_at
             )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
           ON CONFLICT (tenant_id, document_id, user_id)
           DO UPDATE SET
             document_version = EXCLUDED.document_version,
             push_id = EXCLUDED.push_id,
             push_response_id = EXCLUDED.push_response_id,
             sha256_proof = EXCLUDED.sha256_proof,
             acknowledged_at = EXCLUDED.acknowledged_at
           RETURNING id`,
          [
            tenant.id,
            resolvedDocumentId,
            resolvedUserId,
            resolvedVersion,
            push.id,
            savedResponse.id,
            sha256Proof,
            respondedAt,
          ]
        ).catch(() => ({ rows: [] }));

        acknowledgmentId = ackRes.rows[0]?.id || null;
      }
    }

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      response: {
        ...savedResponse,
        acknowledgment_id: acknowledgmentId,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /widget/pushes/:pushId/respond:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur enregistrement réponse push." });
  } finally {
    client.release();
  }
});

router.post("/widget/pushes/:pushId/escalate", async (req, res) => {
  await ensureReferentAndPushSchema();
  const tenant = await resolveWidgetTenant(req);
  if (!tenant) {
    return res.status(401).json({ status: "error", message: "Tenant non identifié." });
  }

  const { pushId } = req.params;
  if (!UUID_REGEX.test(pushId)) {
    return res.status(400).json({ status: "error", message: "Identifiant push invalide." });
  }

  const { userIdentifier, selectedOption, message } = req.body || {};
  const actor = String(userIdentifier || "").trim().toLowerCase();
  if (!actor) {
    return res.status(400).json({ status: "error", message: "Identifiant utilisateur (userIdentifier) requis." });
  }
  const wrongChoice = typeof selectedOption === "string" && selectedOption.trim() ? selectedOption.trim() : null;
  const customNote = typeof message === "string" && message.trim() ? message.trim() : null;

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenant.id]);

    const pushRes = await client.query(
      `SELECT id, module_code, title, document_id, version_to, question_prompt
       FROM referent_pushes
       WHERE id = $1 AND tenant_id = $2
       LIMIT 1`,
      [pushId, tenant.id]
    );
    const push = pushRes.rows[0];
    if (!push) {
      await client.query("ROLLBACK");
      return res.status(404).json({ status: "error", message: "Push introuvable." });
    }

    const refRes = await client.query(
      `SELECT id, full_name, email, role, scopes
       FROM tenant_referents
       WHERE tenant_id = $1 AND ($2::text IS NULL OR $2::text = ANY(scopes))
       ORDER BY CASE WHEN role = 'referent_metier' THEN 0 ELSE 1 END, created_at ASC
       LIMIT 1`,
      [tenant.id, push.module_code || "socle_ri"]
    );
    const referent = refRes.rows[0] || null;

    const topic = [
      `${actor} n'a pas compris la micro-question`,
      push.title ? `(${push.title} ${push.version_to || "V2"})` : "",
      wrongChoice ? `— choix: "${wrongChoice}"` : "",
      referent?.email ? `→ référent: ${referent.email}` : "",
      customNote ? `— ${customNote}` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const escIns = await client.query(
      `INSERT INTO query_logs
         (tenant_id, channel, module_code, cited_document_id, question_topic, unanswered_flag, was_escalated, escalated_to_role)
       VALUES ($1, 'widget_push_quiz', $2, $3, $4, true, true, $5)
       RETURNING id, module_code, cited_document_id, question_topic, was_escalated, unanswered_flag, escalated_to_role, created_at`,
      [
        tenant.id,
        push.module_code || "socle_ri",
        push.document_id || null,
        topic,
        referent?.role || "referent_metier",
      ]
    ).catch(() => ({ rows: [] }));

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      acknowledged: false,
      referent,
      escalation: escIns.rows[0] || null,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /widget/pushes/:pushId/escalate:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur création escalade référent." });
  } finally {
    client.release();
  }
});

router.patch("/referent/pushes/:pushId", referentTokenAuth, async (req, res) => {
  if (!req.referent.canPush) {
    return res.status(403).json({ status: "error", message: "Droits de diffusion insuffisants pour ce référent." });
  }
  const { pushId } = req.params;
  if (!UUID_REGEX.test(pushId)) {
    return res.status(400).json({ status: "error", message: "Identifiant push invalide." });
  }
  const activeVal = typeof req.body?.active === "boolean" ? req.body.active : false;
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const upd = await client.query(
      "UPDATE referent_pushes SET active = $1 WHERE id = $2 AND tenant_id = $3 AND module_code = ANY($4::TEXT[]) RETURNING id, active",
      [activeVal, pushId, req.tenant.id, req.referent.scopes]
    );
    await client.query("COMMIT");
    if (!upd.rows.length) return res.status(404).json({ status: "error", message: "Push introuvable hors périmètre." });
    return res.json({ status: "ok", push: upd.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    return res.status(500).json({ status: "error", message: "Erreur mise à jour push." });
  } finally { client.release(); }
});

router.delete("/referent/pushes/:pushId", referentTokenAuth, async (req, res) => {
  if (!req.referent.canPush) {
    return res.status(403).json({ status: "error", message: "Droits de diffusion insuffisants pour ce référent." });
  }
  const { pushId } = req.params;
  if (!UUID_REGEX.test(pushId)) {
    return res.status(400).json({ status: "error", message: "Identifiant push invalide." });
  }
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const del = await client.query(
      "DELETE FROM referent_pushes WHERE id = $1 AND tenant_id = $2 AND module_code = ANY($3::TEXT[]) RETURNING id",
      [pushId, req.tenant.id, req.referent.scopes]
    );
    await client.query("COMMIT");
    if (!del.rows.length) return res.status(404).json({ status: "error", message: "Push introuvable hors périmètre." });
    return res.json({ status: "ok", deletedId: del.rows[0].id });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    return res.status(500).json({ status: "error", message: "Erreur suppression push." });
  } finally { client.release(); }
});

router.get("/referent/pushes/responses", referentTokenAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const rows = await client.query(
      `SELECT r.id, r.push_id, r.user_identifier, r.selected_option, r.free_text, r.is_correct, r.sha256_proof, r.responded_at,
              p.title AS push_title, p.push_type, p.module_code, p.referent_name
       FROM referent_push_responses r
       JOIN referent_pushes p ON p.id = r.push_id
       WHERE p.tenant_id = $1 AND p.module_code = ANY($2::TEXT[])
       ORDER BY r.responded_at DESC LIMIT 100`,
      [req.tenant.id, req.referent.scopes]
    );
    await client.query("COMMIT");
    return res.json({ status: "ok", responses: rows.rows });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /referent/pushes/responses:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur chargement réponses pushes." });
  } finally {
    client.release();
  }
});


router.post("/referent/escalations/:id/reply", referentTokenAuth, async (req, res) => {
  if (!req.referent.canWrite) {
    return res.status(403).json({ status: "error", message: "Droits en écriture insuffisants pour ce référent." });
  }
  const { id } = req.params;
  if (!UUID_REGEX.test(id)) {
    return res.status(400).json({ status: "error", message: "Identifiant d'escalade invalide." });
  }
  const answer = typeof req.body?.answer === "string" ? req.body.answer.trim() : "";
  if (!answer) {
    return res.status(400).json({ status: "error", message: "La réponse est obligatoire." });
  }
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
    const sha256 = crypto
      .createHash("sha256")
      .update(JSON.stringify({ escalationId: id, tenantId: req.tenant.id, referentId: req.referent.id, answer }))
      .digest("hex");
    const upd = await client.query(
      `UPDATE query_logs
       SET referent_answer = $1,
           referent_answer_sha256 = $2,
           answered_by_role = $3,
           answered_at = NOW(),
           unanswered_flag = false
       WHERE id = $4
         AND tenant_id = $5
         AND COALESCE(module_code, 'socle_ri') = ANY($6::TEXT[])
       RETURNING id, question_topic, referent_answer, referent_answer_sha256, answered_by_role, answered_at`,
      [answer, sha256, req.referent.role, id, req.tenant.id, req.referent.scopes]
    );
    if (!upd.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ status: "error", message: "Escalade introuvable ou hors périmètre." });
    }
    await client.query("COMMIT");
    return res.json({ status: "ok", escalation: upd.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /referent/escalations/:id/reply:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur publication de la réponse." });
  } finally {
    client.release();
  }
});

module.exports = router;
