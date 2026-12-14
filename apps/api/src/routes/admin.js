const express = require("express");
const crypto = require("crypto");
const db = require("../services/db");
const { requireAdminRole } = require("../middleware/tenantAuth");

const router = express.Router();

const ALLOWED_SCOPES = ["socle_ri", "rgpd", "cyber", "sapin_ii", "lcb_ft"];
const SCOPE_LABELS = {
  socle_ri: "Règlement Intérieur & Sécurité",
  rgpd: "RGPD & Protection des données",
  cyber: "Cybersécurité & SI",
  sapin_ii: "Sapin II & Éthique",
  lcb_ft: "LCB-FT & Conformité financière",
};
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let schemaReadyPromise = null;
function ensureAdminSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = db.pool
      .query(`
        ALTER TABLE query_logs
          ADD COLUMN IF NOT EXISTS referent_answer TEXT,
          ADD COLUMN IF NOT EXISTS referent_answer_sha256 VARCHAR(64),
          ADD COLUMN IF NOT EXISTS answered_by_role VARCHAR(100),
          ADD COLUMN IF NOT EXISTS answered_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS referent_acknowledged_at TIMESTAMPTZ;

        CREATE TABLE IF NOT EXISTS tenant_referents (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          full_name TEXT NOT NULL,
          email TEXT NOT NULL,
          role VARCHAR(40) NOT NULL DEFAULT 'referent_metier',
          access_level VARCHAR(25) NOT NULL DEFAULT 'read_write',
          scopes TEXT[] NOT NULL DEFAULT ARRAY['socle_ri']::TEXT[],
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token VARCHAR(96);
        ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token_hash VARCHAR(64);
        ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token_expires_at TIMESTAMPTZ;
        ALTER TABLE tenant_referents ADD COLUMN IF NOT EXISTS access_token_revoked_at TIMESTAMPTZ;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_referents_token_hash ON tenant_referents (access_token_hash) WHERE access_token_hash IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_referents_tenant_email
          ON tenant_referents (tenant_id, LOWER(email));

        ALTER TABLE tenants
          ADD COLUMN IF NOT EXISTS unlimited_custom_domains BOOLEAN NOT NULL DEFAULT FALSE;
      `)
      .catch((err) => {
        console.error("Migration auto admin schema:", err.message);
        schemaReadyPromise = null;
      });
  }
  return schemaReadyPromise;
}

const CUSTOM_DOMAIN_REGEX = /^custom_[a-z0-9_]{2,33}$/;

function normalizeCustomDomainCode(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "";
  const prefixed = cleaned.startsWith("custom_") ? cleaned : `custom_${cleaned}`;
  return prefixed.slice(0, 40).replace(/_+$/, "");
}

function sanitizeScopes(rawScopes) {
  if (!Array.isArray(rawScopes)) return ["socle_ri"];
  const filtered = [
    ...new Set(
      rawScopes
        .filter((s) => typeof s === "string")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => ALLOWED_SCOPES.includes(s) || CUSTOM_DOMAIN_REGEX.test(s))
    ),
  ];
  return filtered.length > 0 ? filtered : ["socle_ri"];
}

function mapReferentRow(row, options = {}) {
  const revoked = Boolean(row.access_token_revoked_at);
  const expired = Boolean(row.access_token_expires_at && new Date(row.access_token_expires_at) <= new Date());
  const payload = {
    id: row.id,
    name: row.full_name,
    email: row.email,
    role: row.role,
    accessLevel: row.access_level,
    scopes: Array.isArray(row.scopes) && row.scopes.length > 0 ? row.scopes : ["socle_ri"],
    tokenExpiresAt: row.access_token_expires_at || null,
    tokenRevokedAt: row.access_token_revoked_at || null,
    tokenStatus: revoked ? "revoked" : expired ? "expired" : "active",
    createdAt: row.created_at,
  };
  if (options.plainToken) {
    payload.accessToken = options.plainToken;
  }
  return payload;
}

async function dispatchReferentEmail({ name, email, accessLevel, scopes, tenantName }) {
  const accessLabel =
    accessLevel === "read_write" ? "Lecture et écriture" : "Lecture seule";
  const scopesList = sanitizeScopes(scopes)
    .map((code) => SCOPE_LABELS[code] || code)
    .join(", ");

  if (!process.env.RESEND_API_KEY || !process.env.MAIL_FROM) {
    return {
      sent: false,
      reason: "Enregistré en base (envoi mail en attente : RESEND_API_KEY / MAIL_FROM non configurés sur Scalingo).",
    };
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.MAIL_FROM,
      to: [email],
      subject: `BOB — Activation de votre rôle de référent conformité (${tenantName || "Gouvernance"})`,
      text:
        `Bonjour ${name},\n\n` +
        `Votre accès référent a été activé sur BOB (Assistant Conformité et Réglementation)${
          tenantName ? ` pour ${tenantName}` : ""
        }.\n` +
        `- Niveau d'accès : ${accessLabel}\n` +
        `- Périmètre(s) attribué(s) : ${scopesList}\n` +
        (process.env.ADMIN_DASHBOARD_URL
          ? `- Accès tableau de bord : ${process.env.ADMIN_DASHBOARD_URL}\n`
          : "") +
        `\nCordialement,\nLa Gouvernance Conformité`,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Resend HTTP ${response.status} ${errText}`.trim());
  }

  return { sent: true };
}

router.get("/admin/overview", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const docsRes = await client.query(
      `SELECT
         COUNT(*)::int AS total_documents,
         COUNT(*) FILTER (WHERE status IN ('active', 'published'))::int AS published_documents,
         COUNT(*) FILTER (WHERE requires_acknowledgment = true)::int AS mandatory_ack_documents
       FROM documents
       WHERE tenant_id = $1`,
      [req.tenant.id]
    );
    const chunksRes = await client.query(
      `SELECT COUNT(*)::int AS total_chunks
       FROM document_chunks c
       WHERE c.tenant_id = $1`,
      [req.tenant.id]
    );
    const queriesRes = await client.query(
      `SELECT
         COUNT(*)::int AS total_queries,
         COUNT(*) FILTER (WHERE unanswered_flag = true OR was_escalated = true)::int AS escalated_queries,
         ROUND(AVG(confidence_score)::numeric, 3) AS avg_confidence
       FROM query_logs
       WHERE tenant_id = $1`,
      [req.tenant.id]
    );
    const acksRes = await client.query(
      `SELECT
         ((SELECT COUNT(*)::int FROM acknowledgments WHERE tenant_id = $1) +
          (SELECT COUNT(*)::int FROM query_logs WHERE tenant_id = $1 AND referent_acknowledged_at IS NOT NULL)) AS total_acknowledgments`,
      [req.tenant.id]
    );

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      tenant: { id: req.tenant.id, name: req.tenant.name },
      overview: {
        ...docsRes.rows[0],
        ...chunksRes.rows[0],
        ...queriesRes.rows[0],
        ...acksRes.rows[0],
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /api/admin/overview:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to load admin overview",
    });
  } finally {
    client.release();
  }
});

router.get("/admin/escalations", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const result = await client.query(
      `SELECT
         id,
         channel,
         module_code,
         question_topic,
         confidence_score,
         unanswered_flag,
         was_escalated,
         escalated_to_role,
         referent_answer,
         referent_answer_sha256,
         answered_by_role,
         answered_at,
         referent_acknowledged_at,
         created_at
       FROM query_logs
       WHERE tenant_id = $1 AND (unanswered_flag = true OR was_escalated = true)
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.tenant.id]
    );

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      tenant: { id: req.tenant.id, name: req.tenant.name },
      escalations: result.rows,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /api/admin/escalations:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to load escalations",
    });
  } finally {
    client.release();
  }
});

router.post("/admin/escalations/:queryId/reply", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const client = await db.pool.connect();
  try {
    const { queryId } = req.params;
    const rawAnswer = req.body?.answer;
    const rawAuthor = req.body?.answeredBy;
    if (!queryId || !UUID_REGEX.test(queryId.trim())) {
      return res.status(400).json({
        status: "error",
        message: 'Valid "queryId" is required',
      });
    }
    if (!rawAnswer || typeof rawAnswer !== "string" || !rawAnswer.trim()) {
      return res.status(400).json({
        status: "error",
        message: 'Field "answer" is required',
      });
    }

    const cleanAnswer = rawAnswer.trim();
    if (cleanAnswer.length > 10000) {
      return res.status(400).json({
        status: "error",
        message: 'Field "answer" must not exceed 10000 characters',
      });
    }
    const authorLabel =
      typeof rawAuthor === "string" && rawAuthor.trim()
        ? rawAuthor.trim().slice(0, 100)
        : "Référent Conformité";
    const sha256Hash = crypto.createHash("sha256").update(cleanAnswer, "utf8").digest("hex");

    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const updateRes = await client.query(
      `UPDATE query_logs
       SET was_escalated = TRUE,
           escalated_to_role = COALESCE(escalated_to_role, 'compliance_referent'),
           referent_answer = $1,
           referent_answer_sha256 = $2,
           answered_by_role = $3,
           answered_at = NOW()
       WHERE id = $4
         AND tenant_id = $5
       RETURNING id, referent_answer, referent_answer_sha256, answered_by_role, answered_at, referent_acknowledged_at`,
      [cleanAnswer, sha256Hash, authorLabel, queryId.trim(), req.tenant.id]
    );

    if (updateRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        status: "error",
        message: "Escalation not found",
      });
    }

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      escalation: updateRes.rows[0],
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /api/admin/escalations/:queryId/reply:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to save referent answer",
    });
  } finally {
    client.release();
  }
});

router.get("/admin/referents", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    let result = await client.query(
      `SELECT id, full_name, email, role, access_level, scopes, access_token_expires_at, access_token_revoked_at, created_at
       FROM tenant_referents
       WHERE tenant_id = $1
       ORDER BY created_at ASC`,
      [req.tenant.id]
    );

    if (result.rowCount === 0) {
      await client.query(
        `INSERT INTO tenant_referents (tenant_id, full_name, email, role, access_level, scopes, access_token, access_token_hash)
         VALUES
           ($1, 'Direction Conformité', 'conformite@atelier-metal.fr', 'admin_conformite', 'read_write', ARRAY['socle_ri','rgpd','cyber','sapin_ii','lcb_ft']::TEXT[], NULL, encode(digest(gen_random_bytes(24)::text, 'sha256'), 'hex')),
           ($1, 'Claire Moreau', 'claire.moreau@atelier-metal.fr', 'referent_metier', 'read_write', ARRAY['socle_ri','cyber']::TEXT[], NULL, encode(digest(gen_random_bytes(24)::text, 'sha256'), 'hex')),
           ($1, 'Marc Lefèvre', 'marc.lefevre@atelier-metal.fr', 'referent_metier', 'read_write', ARRAY['rgpd','sapin_ii','lcb_ft']::TEXT[], NULL, encode(digest(gen_random_bytes(24)::text, 'sha256'), 'hex'))
         ON CONFLICT DO NOTHING`,
        [req.tenant.id]
      );

      result = await client.query(
        `SELECT id, full_name, email, role, access_level, scopes, access_token_expires_at, access_token_revoked_at, created_at
         FROM tenant_referents
         WHERE tenant_id = $1
         ORDER BY created_at ASC`,
        [req.tenant.id]
      );
    }

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      referents: result.rows.map(mapReferentRow),
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /api/admin/referents:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to load referents",
    });
  } finally {
    client.release();
  }
});

router.post("/admin/referents", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const { name, email, role, accessLevel, scopes, sendEmail } = req.body || {};

  if (!name || typeof name !== "string" || !name.trim()) {
    return res.status(400).json({ status: "error", message: "Le nom du référent est requis." });
  }
  if (!email || typeof email !== "string" || !email.includes("@")) {
    return res.status(400).json({ status: "error", message: "Une adresse e-mail valide est requise." });
  }

  const cleanRole = ["admin_conformite", "referent_metier", "auditeur_lecture"].includes(role)
    ? role
    : "referent_metier";
  const cleanAccess = ["read_only", "read_write", "read_write_push"].includes(accessLevel) ? accessLevel : "read_write";
  const cleanScopes =
    cleanRole === "admin_conformite" || cleanRole === "auditeur_lecture"
      ? ALLOWED_SCOPES
      : sanitizeScopes(scopes);

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const plainToken = crypto.randomBytes(24).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(plainToken, "utf8").digest("hex");

    const insertRes = await client.query(
      `INSERT INTO tenant_referents (tenant_id, full_name, email, role, access_level, scopes, access_token, access_token_hash, access_token_revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, NULL)
       ON CONFLICT (tenant_id, LOWER(email))
       DO UPDATE SET
         full_name = EXCLUDED.full_name,
         role = EXCLUDED.role,
         access_level = EXCLUDED.access_level,
         scopes = EXCLUDED.scopes,
         access_token = NULL,
         access_token_hash = EXCLUDED.access_token_hash,
         access_token_revoked_at = NULL,
         updated_at = NOW()
       RETURNING id, full_name, email, role, access_level, scopes, access_token_expires_at, access_token_revoked_at, created_at`,
      [req.tenant.id, name.trim(), email.trim().toLowerCase(), cleanRole, cleanAccess, cleanScopes, tokenHash]
    );

    await client.query("COMMIT");

    const referent = mapReferentRow(insertRes.rows[0], { plainToken });
    let emailStatus = { sent: false };

    if (sendEmail) {
      try {
        emailStatus = await dispatchReferentEmail({
          name: referent.name,
          email: referent.email,
          accessLevel: referent.accessLevel,
          scopes: referent.scopes,
          tenantName: req.tenant.name,
        });
      } catch (mailErr) {
        emailStatus = { sent: false, reason: `Échec envoi mail : ${mailErr.message}` };
      }
    }

    return res.status(201).json({
      status: "ok",
      referent,
      emailStatus,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /api/admin/referents:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Impossible d'enregistrer le référent.",
    });
  } finally {
    client.release();
  }
});

router.patch("/admin/referents/:referentId", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const { referentId } = req.params;
  if (!UUID_REGEX.test(referentId || "")) {
    return res.status(400).json({ status: "error", message: "Identifiant référent invalide." });
  }

  const { accessLevel, scopes } = req.body || {};
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const currentRes = await client.query(
      `SELECT id, full_name, email, role, access_level, scopes
       FROM tenant_referents
       WHERE id = $1 AND tenant_id = $2`,
      [referentId, req.tenant.id]
    );

    if (currentRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ status: "error", message: "Référent introuvable." });
    }

    const current = currentRes.rows[0];
    const nextAccess =
      ["read_only", "read_write", "read_write_push"].includes(accessLevel)
        ? accessLevel
        : current.access_level;
    const nextScopes = Array.isArray(scopes) ? sanitizeScopes(scopes) : current.scopes;

    const updateRes = await client.query(
      `UPDATE tenant_referents
       SET access_level = $1,
           scopes = $2,
           updated_at = NOW()
       WHERE id = $3 AND tenant_id = $4
       RETURNING id, full_name, email, role, access_level, scopes, access_token, created_at`,
      [nextAccess, nextScopes, referentId, req.tenant.id]
    );

    const { revokeToken } = req.body || {};
    if (typeof revokeToken === "boolean") {
      await client.query(
        `UPDATE tenant_referents
         SET access_token_revoked_at = $1,
             updated_at = NOW()
         WHERE id = $2 AND tenant_id = $3`,
        [revokeToken ? new Date().toISOString() : null, referentId, req.tenant.id]
      );
    }

    const refreshed = await client.query(
      `SELECT id, full_name, email, role, access_level, scopes, access_token_expires_at, access_token_revoked_at, created_at
       FROM tenant_referents
       WHERE id = $1 AND tenant_id = $2`,
      [referentId, req.tenant.id]
    );

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      referent: mapReferentRow(refreshed.rows[0] || updateRes.rows[0]),
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur PATCH /api/admin/referents/:referentId:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Impossible de mettre à jour le référent.",
    });
  } finally {
    client.release();
  }
});


router.post("/admin/referents/:referentId/rotate-token", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const { referentId } = req.params;
  if (!UUID_REGEX.test(referentId || "")) {
    return res.status(400).json({ status: "error", message: "Identifiant référent invalide." });
  }
  const rawExpiresInDays = Number(req.body?.expiresInDays);
  const expiresAt =
    Number.isFinite(rawExpiresInDays) && rawExpiresInDays > 0 && rawExpiresInDays <= 3650
      ? new Date(Date.now() + rawExpiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const plainToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(plainToken, "utf8").digest("hex");

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const upd = await client.query(
      `UPDATE tenant_referents
       SET access_token = NULL,
           access_token_hash = $1,
           access_token_expires_at = $2,
           access_token_revoked_at = NULL,
           updated_at = NOW()
       WHERE id = $3 AND tenant_id = $4
       RETURNING id, full_name, email, role, access_level, scopes, access_token_expires_at, access_token_revoked_at, created_at`,
      [tokenHash, expiresAt, referentId, req.tenant.id]
    );

    if (upd.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ status: "error", message: "Référent introuvable." });
    }

    await client.query("COMMIT");

    return res.json({
      status: "ok",
      referent: mapReferentRow(upd.rows[0], { plainToken }),
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur POST /api/admin/referents/:referentId/rotate-token:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Impossible de renouveler le jeton référent.",
    });
  } finally {
    client.release();
  }
});

router.delete("/admin/referents/:referentId", requireAdminRole, async (req, res) => {
  await ensureAdminSchema();
  const { referentId } = req.params;
  if (!UUID_REGEX.test(referentId || "")) {
    return res.status(400).json({ status: "error", message: "Identifiant référent invalide." });
  }

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM tenant_referents WHERE tenant_id = $1`,
      [req.tenant.id]
    );

    if ((countRes.rows[0]?.total || 0) <= 1) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        status: "error",
        message: "Impossible de supprimer le dernier référent du tenant.",
      });
    }

    const delRes = await client.query(
      `DELETE FROM tenant_referents WHERE id = $1 AND tenant_id = $2 RETURNING id`,
      [referentId, req.tenant.id]
    );

    if (delRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ status: "error", message: "Référent introuvable." });
    }

    await client.query("COMMIT");

    return res.json({ status: "ok", deletedId: referentId });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur DELETE /api/admin/referents/:referentId:", err.message);
    return res.status(500).json({
      status: "error",
      message: "Impossible de supprimer le référent.",
    });
  } finally {
    client.release();
  }
});

router.post("/admin/referents/notify", requireAdminRole, async (req, res) => {
  const { name, email, accessLevel, scopes } = req.body || {};
  if (!name || !email) {
    return res.status(400).json({ status: "error", message: "Nom et e-mail requis." });
  }

  try {
    const result = await dispatchReferentEmail({
      name: name.trim(),
      email: email.trim(),
      accessLevel,
      scopes,
      tenantName: req.tenant?.name,
    });
    return res.json({ status: "ok", ...result });
  } catch (err) {
    return res.status(502).json({
      status: "error",
      message: err.message,
    });
  }
});


router.get("/admin/pushes/responses", requireAdminRole, async (req, res) => {
  const tenantId = req.tenant && req.tenant.id;
  if (!tenantId) return res.status(401).json({ status: "error", message: "Tenant requis." });
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    const rows = await client.query(
      `SELECT r.id, r.push_id, r.user_identifier, r.selected_option, r.free_text, r.is_correct, r.sha256_proof, r.responded_at,
              p.title AS push_title, p.push_type, p.module_code, p.referent_name
       FROM referent_push_responses r
       JOIN referent_pushes p ON p.id = r.push_id
       WHERE p.tenant_id = $1
       ORDER BY r.responded_at DESC LIMIT 200`,
      [tenantId]
    );
    await client.query("COMMIT");
    return res.json({ status: "ok", responses: rows.rows });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /admin/pushes/responses:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur chargement réponses pushes admin." });
  } finally {
    client.release();
  }
});


router.get("/admin/domains", requireAdminRole, async (req, res) => {
  const tenantId = req.tenant && req.tenant.id;
  if (!tenantId) return res.status(401).json({ status: "error", message: "Tenant requis." });

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);

    const countsRes = await client.query(
      `SELECT COALESCE(domain_id, LOWER(TRIM(module_code))) AS domain_code, COUNT(*)::int AS doc_count
       FROM documents
       WHERE tenant_id = $1 AND status IN ('active', 'published')
       GROUP BY 1`,
      [tenantId]
    );
    const countMap = new Map(countsRes.rows.map((r) => [r.domain_code, r.doc_count]));

    const customRes = await client.query(
      `SELECT id, code, label, description, active, created_at
       FROM tenant_domains
       WHERE tenant_id = $1
       ORDER BY created_at ASC, code ASC`,
      [tenantId]
    );
    await client.query("COMMIT");

    const builtInDomains = ALLOWED_SCOPES.map((code) => ({
      id: null,
      code,
      label: SCOPE_LABELS[code] || code,
      description: null,
      active: true,
      isCustom: false,
      documentCount: countMap.get(code) || 0,
    }));

    const customDomains = customRes.rows.map((row) => ({
      id: row.id,
      code: row.code,
      label: row.label,
      description: row.description || null,
      active: row.active,
      isCustom: true,
      documentCount: countMap.get(row.code) || 0,
      createdAt: row.created_at,
    }));

    return res.json({
      status: "ok",
      domains: [...builtInDomains, ...customDomains],
      customDomains,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur GET /admin/domains:", err.message);
    return res.status(500).json({ status: "error", message: "Erreur chargement des domaines." });
  } finally {
    client.release();
  }
});

router.post("/admin/domains", requireAdminRole, async (req, res) => {
  const tenantId = req.tenant && req.tenant.id;
  if (!tenantId) return res.status(401).json({ status: "error", message: "Tenant requis." });

  const { label, code, description } = req.body || {};
  const cleanLabel = typeof label === "string" ? label.trim() : "";
  if (!cleanLabel || cleanLabel.length < 2 || cleanLabel.length > 120) {
    return res.status(400).json({
      status: "error",
      message: "Le libellé du domaine est requis (2 à 120 caractères).",
    });
  }

  const normalizedCode = normalizeCustomDomainCode(
    typeof code === "string" && code.trim() ? code : cleanLabel
  );
  if (!CUSTOM_DOMAIN_REGEX.test(normalizedCode)) {
    return res.status(400).json({
      status: "error",
      message: "Code domaine invalide (attendu : custom_[a-z0-9_]{2,33}).",
    });
  }

  const cleanDesc =
    typeof description === "string" && description.trim()
      ? description.trim().slice(0, 1000)
      : null;

  const client = await db.pool.connect();
  try {
    await ensureAdminSchema();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);

    const quotaRes = await client.query(
      `SELECT
         COALESCE(t.unlimited_custom_domains, false) AS unlimited_custom_domains,
         COUNT(td.id)::int AS custom_domains_count
       FROM tenants t
       LEFT JOIN tenant_domains td
         ON td.tenant_id = t.id
        AND td.code LIKE 'custom\_%' ESCAPE '\'
       WHERE t.id = $1
       GROUP BY t.id, t.unlimited_custom_domains`,
      [tenantId]
    );

    const unlimitedCustom = Boolean(quotaRes.rows[0]?.unlimited_custom_domains);
    const currentCustomCount = Number(quotaRes.rows[0]?.custom_domains_count || 0);

    if (!unlimitedCustom && currentCustomCount >= 1) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        status: "error",
        code: "custom_domain_limit_reached",
        message:
          "Votre offre inclut 1 domaine custom. Activez l'option domaines custom illimités depuis la console provider pour en créer davantage.",
        quota: {
          used: currentCustomCount,
          limit: 1,
          unlimited: false,
        },
      });
    }

    const ins = await client.query(
      `INSERT INTO tenant_domains (tenant_id, code, label, description, active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING id, code, label, description, active, created_at`,
      [tenantId, normalizedCode, cleanLabel, cleanDesc]
    );
    await client.query("COMMIT");

    const row = ins.rows[0];
    return res.status(201).json({
      status: "ok",
      domain: {
        id: row.id,
        code: row.code,
        label: row.label,
        description: row.description,
        active: row.active,
        isCustom: true,
        documentCount: 0,
        createdAt: row.created_at,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err.code === "23505") {
      return res.status(409).json({
        status: "error",
        message: "Un domaine personnalisé avec ce code existe déjà pour cette entreprise.",
      });
    }
    console.error("Erreur POST /admin/domains:", err.message);
    return res.status(500).json({ status: "error", message: "Impossible de créer le domaine personnalisé." });
  } finally {
    client.release();
  }
});

router.patch("/admin/domains/:domainId", requireAdminRole, async (req, res) => {
  const tenantId = req.tenant && req.tenant.id;
  if (!tenantId) return res.status(401).json({ status: "error", message: "Tenant requis." });

  const { domainId } = req.params;
  if (!UUID_REGEX.test(domainId)) {
    return res.status(400).json({ status: "error", message: "Identifiant domaine invalide." });
  }

  const { label, description, active } = req.body || {};
  const updates = [];
  const params = [domainId, tenantId];

  if (label !== undefined) {
    const cleanLabel = typeof label === "string" ? label.trim() : "";
    if (!cleanLabel || cleanLabel.length < 2 || cleanLabel.length > 120) {
      return res.status(400).json({
        status: "error",
        message: "Le libellé du domaine doit contenir entre 2 et 120 caractères.",
      });
    }
    params.push(cleanLabel);
    updates.push(`label = $${params.length}`);
  }

  if (description !== undefined) {
    const cleanDesc =
      typeof description === "string" && description.trim()
        ? description.trim().slice(0, 1000)
        : null;
    params.push(cleanDesc);
    updates.push(`description = $${params.length}`);
  }

  if (active !== undefined) {
    if (typeof active !== "boolean") {
      return res.status(400).json({ status: "error", message: "Le champ active doit être un booléen." });
    }
    params.push(active);
    updates.push(`active = $${params.length}`);
  }

  if (updates.length === 0) {
    return res.status(400).json({ status: "error", message: "Aucune modification fournie." });
  }

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);

    const upd = await client.query(
      `UPDATE tenant_domains
       SET ${updates.join(", ")}
       WHERE id = $1 AND tenant_id = $2
       RETURNING id, code, label, description, active, created_at`,
      params
    );
    await client.query("COMMIT");

    if (upd.rowCount === 0) {
      return res.status(404).json({ status: "error", message: "Domaine personnalisé introuvable." });
    }

    const row = upd.rows[0];
    return res.json({
      status: "ok",
      domain: {
        id: row.id,
        code: row.code,
        label: row.label,
        description: row.description,
        active: row.active,
        isCustom: true,
        createdAt: row.created_at,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Erreur PATCH /admin/domains/:domainId:", err.message);
    return res.status(500).json({ status: "error", message: "Impossible de mettre à jour le domaine." });
  } finally {
    client.release();
  }
});

module.exports = router;
