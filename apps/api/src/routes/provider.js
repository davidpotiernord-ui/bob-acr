const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const express = require("express");
const crypto = require("crypto");
const db = require("../services/db");
const { embedText } = require("../services/llm");

const router = express.Router();

async function runProviderQuery(sql, params = []) {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', '', true), set_config('app.provider_mode', 'on', true)");
    const res = await client.query(sql, params);
    await client.query("COMMIT");
    return res;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let providerSchemaReady = null;
function ensureProviderSchema() {
  if (!providerSchemaReady) {
    providerSchemaReady = runProviderQuery(`
      ALTER TABLE tenants
        ADD COLUMN IF NOT EXISTS unlimited_custom_domains BOOLEAN NOT NULL DEFAULT FALSE;
    `).catch((err) => {
      console.error("[provider/schema]", err.message);
      providerSchemaReady = null;
    });
  }
  return providerSchemaReady;
}



function toVector1536Literal(embedding) {
const targetDim = 1536;
const arr = Array.isArray(embedding) ? embedding.slice(0, targetDim) : [];
while (arr.length < targetDim) {
arr.push(0);
}
return `[${arr.map((n) => Number(n) || 0).join(",")}]`;
}

function chunkText(rawText, maxLen = 900, overlap = 120) {
const normalized = rawText.replace(/\r\n/g, "\n").trim();
if (!normalized) return [];

const paragraphs = normalized.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
const chunks = [];
let buffer = "";

for (const para of paragraphs) {
if (!buffer) {
  buffer = para;
} else if (buffer.length + 2 + para.length <= maxLen) {
  buffer += `\n\n${para}`;
} else {
  chunks.push(buffer);
  const tail = buffer.slice(Math.max(0, buffer.length - overlap));
  buffer = `${tail}\n\n${para}`.slice(0, maxLen);
}
}

if (buffer) {
chunks.push(buffer);
}

return chunks;
}

// 1. Santé plateforme & état du verrouillage RLS
router.get("/overview", async (req, res) => {
try {
const start = Date.now();
const [{ rows: rlsRows }, { rows: kpiRows }, { rows: moduleRows }] = await Promise.all([
  runProviderQuery(`
    SELECT relname, relrowsecurity, relforcerowsecurity
    FROM pg_class
    WHERE relname IN ('documents', 'document_chunks', 'users', 'query_logs')
    ORDER BY relname
  `),
  runProviderQuery(`
    SELECT
      (SELECT COUNT(*)::int FROM tenants) AS tenants_count,
      (SELECT COUNT(*)::int FROM tenants WHERE COALESCE(use_shared_base, true) = true) AS shared_base_tenants_count,
      (SELECT COUNT(*)::int FROM documents WHERE is_shared_base = true AND status IN ('published', 'active')) AS active_shared_docs_count,
      (SELECT COUNT(*)::int FROM users WHERE COALESCE(is_active, true) = true) AS active_users_count,
      (SELECT COUNT(*)::int FROM query_logs) AS total_queries_count,
      (SELECT COUNT(*)::int FROM query_logs WHERE unanswered_flag = true) AS unanswered_queries_count,
      (SELECT COUNT(*)::int FROM query_logs WHERE was_escalated = true) AS escalated_queries_count
  `),
  runProviderQuery(`
    SELECT
      COALESCE(module_code, 'non_classe') AS module_code,
      COUNT(*)::int AS queries_count,
      COUNT(*) FILTER (WHERE unanswered_flag = true)::int AS unanswered_count,
      COUNT(*) FILTER (WHERE was_escalated = true)::int AS escalated_count
    FROM query_logs
    GROUP BY COALESCE(module_code, 'non_classe')
    ORDER BY queries_count DESC
  `),
]);

return res.json({
  status: "ok",
  db_latency_ms: Date.now() - start,
  rls: rlsRows,
  totals: kpiRows[0] || {},
  by_module: moduleRows,
  privacy_guarantee: "zero_pii_zero_prompt_content",
});
} catch (err) {
console.error("[provider/overview]", err);
return res.status(500).json({ error: "Erreur lecture supervision plateforme" });
}
});

// 2. Statistiques agrégées par tenant (aucune identité salarié ni contenu de flux)
router.get("/tenants", async (req, res) => {
try {
await ensureProviderSchema();
const { rows } = await runProviderQuery(`
  SELECT
    t.id,
    t.name,
    t.slug,
    t.country_code,
    t.plan_tier,
    COALESCE(t.auth_mode, 'sso') AS auth_mode,
    COALESCE(t.use_shared_base, true) AS use_shared_base,
    COALESCE(t.unlimited_custom_domains, false) AS unlimited_custom_domains,
    COUNT(DISTINCT td.id) FILTER (WHERE td.code LIKE 'custom\_%' ESCAPE '\')::int AS custom_domains_count,
    CASE WHEN COALESCE(t.unlimited_custom_domains, false) THEN NULL ELSE 1 END AS custom_domains_quota,
    COUNT(DISTINCT u.id)::int AS active_users_count,
    COUNT(DISTINCT d.id) FILTER (WHERE COALESCE(d.is_shared_base, false) = false AND d.status IN ('published', 'active'))::int AS private_active_docs_count,
    COUNT(q.id)::int AS queries_count,
    COUNT(q.id) FILTER (WHERE q.unanswered_flag = true)::int AS unanswered_count,
    COUNT(q.id) FILTER (WHERE q.was_escalated = true)::int AS escalated_count,
    ROUND(AVG(q.confidence_score)::numeric, 3) AS avg_confidence_score,
    MAX(q.created_at) AS last_query_at
  FROM tenants t
  LEFT JOIN tenant_domains td ON td.tenant_id = t.id
  LEFT JOIN users u ON u.tenant_id = t.id AND COALESCE(u.is_active, true) = true
  LEFT JOIN documents d ON d.tenant_id = t.id
  LEFT JOIN query_logs q ON q.tenant_id = t.id
  GROUP BY t.id
  ORDER BY queries_count DESC, t.name ASC
`);

return res.json({ tenants: rows });
} catch (err) {
console.error("[provider/tenants]", err);
return res.status(500).json({ error: "Erreur chargement statistiques tenants" });
}
});

// 3. Catalogue du socle mutualisé (is_shared_base = true)
router.get("/shared-documents", async (req, res) => {
try {
const { rows } = await runProviderQuery(`
  SELECT
    d.id,
    d.module_code,
    d.title,
    d.version,
    d.sha256_hash,
    d.status,
    d.audience_scope,
    d.published_at,
    d.created_at,
    COUNT(c.id)::int AS chunks_count
  FROM documents d
  LEFT JOIN document_chunks c ON c.document_id = d.id
  WHERE d.is_shared_base = true
  GROUP BY d.id
  ORDER BY d.created_at DESC
`);

return res.json({ documents: rows });
} catch (err) {
console.error("[provider/shared-documents GET]", err);
return res.status(500).json({ error: "Erreur lecture socle mutualisé" });
}
});

router.post("/shared-documents", async (req, res) => {
const client = await db.pool.connect();
try {
const {
  module_code = "socle_ri",
  title,
  version = "1.0",
  audience_scope = "all",
  status = "published",
  content = "",
} = req.body || {};

if (!title || !String(title).trim()) {
  return res.status(400).json({ error: "Le titre du document mutualisé est requis." });
}
if (!content || !String(content).trim()) {
  return res.status(400).json({ error: "Le contenu textuel du document est requis pour l'indexation vectorielle RAG." });
}

const cleanTitle = String(title).trim().slice(0, 255);
const cleanModule = String(module_code).trim().slice(0, 50) || "socle_ri";
const cleanVersion = String(version).trim().slice(0, 50) || "1.0";
const cleanStatus = ["draft", "published", "active", "archived"].includes(status)
  ? (status === "active" ? "published" : status)
  : "published";
const cleanContent = String(content).trim();

const sha256Hash = crypto.createHash("sha256").update(cleanContent, "utf8").digest("hex");
const chunks = chunkText(cleanContent);
if (chunks.length === 0) {
  return res.status(400).json({ error: "Le contenu n'a produit aucun segment exploitable." });
}

const embeddedChunks = [];
for (let i = 0; i < chunks.length; i += 1) {
  const embedding = await embedText(chunks[i]);
  embeddedChunks.push({
    index: i,
    content: chunks[i],
    vectorLiteral: toVector1536Literal(embedding),
  });
}

await client.query("BEGIN");
await client.query("SELECT set_config('app.current_tenant_id', '', true), set_config('app.provider_mode', 'on', true)");

const { rows } = await client.query(
  `
  INSERT INTO documents (
    tenant_id,
    is_shared_base,
    module_code,
    title,
    version,
    sha256_hash,
    status,
    audience_scope,
    published_at
  )
  VALUES (
    NULL,
    true,
    $1,
    $2,
    $3,
    $4,
    $5,
    $6,
    CASE WHEN $5::varchar = 'published' THEN NOW() ELSE NULL END
  )
  RETURNING id, module_code, title, version, sha256_hash, status, audience_scope, published_at, created_at
  `,
  [cleanModule, cleanTitle, cleanVersion, sha256Hash, cleanStatus, String(audience_scope).trim() || "all"]
);

const createdDoc = rows[0];

for (const chunk of embeddedChunks) {
  await client.query(
    `
    INSERT INTO document_chunks (
      document_id,
      tenant_id,
      is_shared_base,
      module_code,
      chunk_index,
      content,
      page_number,
      embedding
    )
    VALUES ($1, NULL, true, $2, $3, $4, $5, $6::vector(1536))
    `,
    [createdDoc.id, cleanModule, chunk.index, chunk.content, chunk.index + 1, chunk.vectorLiteral]
  );
}

await client.query("COMMIT");

return res.status(201).json({
  document: createdDoc,
  chunks_indexed: embeddedChunks.length,
});
} catch (err) {
await client.query("ROLLBACK").catch(() => {});
console.error("[provider/shared-documents POST]", err);
return res.status(500).json({ error: "Erreur indexation document mutualisé" });
} finally {
client.release();
}
});

router.delete("/shared-documents/:id", async (req, res) => {
if (!UUID_V4_REGEX.test(String(req.params.id || "").trim())) {
return res.status(400).json({ status: "error", message: "Identifiant invalide." });
}
const client = await db.pool.connect();
try {
await client.query("BEGIN");
await client.query("SELECT set_config('app.current_tenant_id', '', true), set_config('app.provider_mode', 'on', true)");
const { rows } = await client.query(
  "SELECT id FROM documents WHERE id = $1 AND is_shared_base = true",
  [req.params.id]
);
if (!rows[0]) {
  await client.query("ROLLBACK");
  return res.status(404).json({ error: "Document mutualisé introuvable." });
}
await client.query("DELETE FROM document_chunks WHERE document_id = $1", [req.params.id]);
await client.query("DELETE FROM documents WHERE id = $1 AND is_shared_base = true", [req.params.id]);
await client.query("COMMIT");
return res.json({ deleted: true, id: req.params.id });
} catch (err) {
await client.query("ROLLBACK").catch(() => {});
console.error("[provider/shared-documents DELETE]", err);
return res.status(500).json({ error: "Erreur suppression document mutualisé" });
} finally {
client.release();
}
});

router.patch("/shared-documents/:id/status", async (req, res) => {
  if (!UUID_V4_REGEX.test(String(req.params.id || "").trim())) {
    return res.status(400).json({ status: "error", message: "Identifiant invalide." });
  }
try {
const { id } = req.params;
const { status } = req.body || {};
if (!["draft", "published", "active", "archived"].includes(status)) {
  return res.status(400).json({ error: "Statut invalide (draft, published, archived)." });
}
const normalizedStatus = status === "active" ? "published" : status;

const { rows } = await runProviderQuery(
  `
  UPDATE documents
  SET status = $1::varchar,
      published_at = CASE WHEN $1::varchar = 'published' AND published_at IS NULL THEN NOW() ELSE published_at END
  WHERE id = $2 AND is_shared_base = true
  RETURNING id, module_code, title, version, sha256_hash, status, audience_scope, published_at, created_at
  `,
  [normalizedStatus, id]
);

if (!rows[0]) {
  return res.status(404).json({ error: "Document mutualisé introuvable." });
}

return res.json({ document: rows[0] });
} catch (err) {
console.error("[provider/shared-documents PATCH]", err);
return res.status(500).json({ error: "Erreur mise à jour statut document" });
}
});


// 4. Journal d'erreurs techniques par tenant (maintenance opérateur)
router.get("/errors", async (req, res) => {
  try {
    const { tenant_id, status = "open", limit = "50" } = req.query || {};
    const params = [];
    const conditions = [];

    if (tenant_id && tenant_id !== "all") {
      params.push(tenant_id);
      conditions.push(`e.tenant_id = ${params.length}::uuid`);
    }
    if (status === "open") {
      conditions.push("e.resolved_at IS NULL");
    } else if (status === "resolved") {
      conditions.push("e.resolved_at IS NOT NULL");
    }

    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    params.push(safeLimit);

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const { rows } = await runProviderQuery(
      `
      SELECT
        e.id,
        e.tenant_id,
        COALESCE(t.name, 'Plateforme globale') AS tenant_name,
        e.category,
        e.severity,
        e.error_code,
        e.http_status,
        e.occurrences_count,
        e.last_seen_at,
        e.recommended_action,
        e.summary,
        e.endpoint,
        e.resolved_at,
        e.created_at
      FROM provider_error_logs e
      LEFT JOIN tenants t ON t.id = e.tenant_id
      ${whereClause}
      ORDER BY COALESCE(e.last_seen_at, e.created_at) DESC
      LIMIT ${params.length}
      `,
      params
    );

    return res.json({ errors: rows });
  } catch (err) {
    console.error("[provider/errors GET]", err);
    return res.status(500).json({ error: "Erreur lecture journal d'erreurs" });
  }
});

router.patch("/errors/:id/resolve", async (req, res) => {
  if (!UUID_V4_REGEX.test(String(req.params.id || "").trim())) {
    return res.status(400).json({ status: "error", message: "Identifiant invalide." });
  }
  try {
    const { id } = req.params;
    const { resolved = true } = req.body || {};
    const { rows } = await runProviderQuery(
      `
      UPDATE provider_error_logs
      SET resolved_at = CASE WHEN $1 THEN NOW() ELSE NULL END
      WHERE id = $2::uuid
      RETURNING id, resolved_at
      `,
      [Boolean(resolved), id]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: "Entrée de journal introuvable." });
    }
    return res.json({ error_log: rows[0] });
  } catch (err) {
    console.error("[provider/errors PATCH]", err);
    return res.status(500).json({ error: "Erreur acquittement incident" });
  }
});


router.patch("/tenants/:tenantId/custom-domains", async (req, res) => {
  if (!UUID_V4_REGEX.test(String(req.params.tenantId || "").trim())) {
    return res.status(400).json({ status: "error", message: "Identifiant tenant invalide." });
  }
  try {
    await ensureProviderSchema();
    const { tenantId } = req.params;
    const rawFlag = req.body?.unlimitedCustomDomains ?? req.body?.unlimited_custom_domains;
    if (typeof rawFlag !== "boolean") {
      return res.status(400).json({ error: "Le paramètre unlimitedCustomDomains (booléen) est requis." });
    }

    const { rows } = await runProviderQuery(
      `
      UPDATE tenants
      SET unlimited_custom_domains = $1
      WHERE id = $2::uuid
      RETURNING id, name, slug, COALESCE(unlimited_custom_domains, false) AS unlimited_custom_domains
      `,
      [rawFlag, tenantId]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: "Tenant introuvable." });
    }
    providerStatsCache.expiresAt = 0;

    return res.json({ status: "ok", tenant: rows[0] });
  } catch (err) {
    console.error("[provider/tenants/custom-domains PATCH]", err);
    return res.status(500).json({ error: "Erreur mise à jour quota domaines custom." });
  }
});


// 5. Statistiques consolidées Console Provider (Cache 10 min + isolation transactionnelle SET LOCAL)
let providerStatsCache = { data: null, expiresAt: 0 };
const PROVIDER_STATS_TTL_MS = 10 * 60 * 1000;

async function fetchProviderDashboardStats() {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', '', true), set_config('app.provider_mode', 'on', true)");

    const globalRes = await client.query(`
        WITH tenant_count AS (SELECT COUNT(*)::int AS total_tenants FROM tenants),
        user_stats AS (
          SELECT
            COUNT(*) FILTER (WHERE is_active = TRUE)::int AS total_active_accounts,
            COUNT(*) FILTER (WHERE is_active = TRUE AND last_login_at >= NOW() - INTERVAL '30 days')::int AS active_users_30d
          FROM users
        ),
        query_stats AS (
          SELECT
            COUNT(*)::int AS total_queries,
            COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS queries_30d,
            COUNT(*) FILTER (WHERE unanswered_flag = TRUE)::int AS unanswered_queries,
            COUNT(*) FILTER (WHERE was_escalated = TRUE)::int AS escalated_queries,
            COALESCE(ROUND(AVG(confidence_score), 3), 0) AS avg_confidence_score,
            COALESCE(SUM(prompt_tokens + completion_tokens), 0)::bigint AS total_tokens,
            COALESCE(ROUND(SUM(estimated_cost_eur), 2), 0) AS total_llm_cost_eur
          FROM query_logs
        ),
        ack_stats AS (SELECT COUNT(*)::int AS total_acknowledgments FROM acknowledgments),
        storage_stats AS (
          SELECT COALESCE(SUM(pg_column_size(embedding) + pg_column_size(content)), 0) AS logical_vector_bytes
          FROM document_chunks
        ),
        error_stats AS (
          SELECT COALESCE(SUM(occurrences_count), 0)::int AS unresolved_errors
          FROM provider_error_logs WHERE resolved_at IS NULL
        )
        SELECT
          tc.total_tenants AS active_clients_count,
          us.total_active_accounts,
          us.active_users_30d,
          qs.total_queries,
          qs.queries_30d,
          COALESCE(ROUND((qs.unanswered_queries::numeric / NULLIF(qs.total_queries, 0)) * 100, 2), 0) AS unanswered_rate_pct,
          COALESCE(ROUND((qs.escalated_queries::numeric / NULLIF(qs.total_queries, 0)) * 100, 2), 0) AS escalation_rate_pct,
          qs.avg_confidence_score,
          qs.total_tokens,
          qs.total_llm_cost_eur,
          acks.total_acknowledgments,
          COALESCE(ROUND(acks.total_acknowledgments::numeric / NULLIF(tc.total_tenants, 0), 1), 0) AS avg_acknowledgments_per_client,
          COALESCE(ROUND(ss.logical_vector_bytes / 1048576.0, 2), 0) AS total_vector_storage_mb,
          COALESCE(ROUND((ss.logical_vector_bytes / 1048576.0) / NULLIF(tc.total_tenants, 0), 2), 0) AS avg_storage_per_client_mb,
          es.unresolved_errors
        FROM tenant_count tc
        CROSS JOIN user_stats us
        CROSS JOIN query_stats qs
        CROSS JOIN ack_stats acks
        CROSS JOIN storage_stats ss
        CROSS JOIN error_stats es
      `);
    const domainsRes = await client.query(`
        WITH all_active_domains AS (
          SELECT t.id AS tenant_id, m.key AS domain_code, UPPER(m.key) AS domain_label, FALSE AS is_custom
          FROM tenants t
          CROSS JOIN LATERAL jsonb_each_text(t.active_modules) m
          WHERE m.value = 'true'
          UNION ALL
          SELECT td.tenant_id, td.code AS domain_code, td.label AS domain_label, TRUE AS is_custom
          FROM tenant_domains td
          WHERE td.active = TRUE
        ),
        query_by_module AS (
          SELECT
            COALESCE(module_code, 'non_classe') AS domain_code,
            COUNT(*)::int AS total_queries,
            COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS queries_30d,
            COUNT(*) FILTER (WHERE unanswered_flag = TRUE)::int AS unanswered_count,
            COUNT(*) FILTER (WHERE was_escalated = TRUE)::int AS escalated_count,
            ROUND(AVG(confidence_score), 3) AS avg_confidence
          FROM query_logs
          GROUP BY COALESCE(module_code, 'non_classe')
        )
        SELECT
          d.domain_code,
          MAX(d.domain_label) AS domain_label,
          BOOL_OR(d.is_custom) AS is_custom,
          COUNT(DISTINCT d.tenant_id)::int AS clients_using_domain,
          COALESCE(q.total_queries, 0)::int AS total_queries,
          COALESCE(q.queries_30d, 0)::int AS queries_30d,
          COALESCE(q.unanswered_count, 0)::int AS unanswered_count,
          COALESCE(ROUND((COALESCE(q.unanswered_count, 0)::numeric / NULLIF(q.total_queries, 0)) * 100, 1), 0) AS unanswered_rate_pct,
          COALESCE(q.escalated_count, 0)::int AS escalated_count,
          q.avg_confidence
        FROM all_active_domains d
        LEFT JOIN query_by_module q ON q.domain_code = d.domain_code
        GROUP BY d.domain_code, q.total_queries, q.queries_30d, q.unanswered_count, q.escalated_count, q.avg_confidence
        ORDER BY total_queries DESC, clients_using_domain DESC
      `);
    const channelsRes = await client.query(`
        SELECT
          channel,
          COUNT(*)::int AS total_queries,
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS queries_30d,
          COALESCE(ROUND((COUNT(*)::numeric / NULLIF(SUM(COUNT(*)) OVER (), 0)) * 100, 1), 0) AS share_pct,
          COALESCE(ROUND(AVG(confidence_score), 3), 0) AS avg_confidence
        FROM query_logs
        GROUP BY channel
        ORDER BY total_queries DESC
      `);
    const tenantsRes = await client.query(`
        WITH std_domains AS (
          SELECT t.id AS tenant_id, COUNT(*) FILTER (WHERE m.value = 'true')::int AS std_domains_count
          FROM tenants t
          LEFT JOIN LATERAL jsonb_each_text(t.active_modules) m ON TRUE
          GROUP BY t.id
        ),
        custom_domains AS (
          SELECT tenant_id, COUNT(*) FILTER (WHERE active = TRUE)::int AS custom_domains_count
          FROM tenant_domains GROUP BY tenant_id
        ),
        user_metrics AS (
          SELECT
            tenant_id,
            COUNT(*) FILTER (WHERE is_active = TRUE)::int AS active_accounts,
            COUNT(*) FILTER (WHERE is_active = TRUE AND last_login_at >= NOW() - INTERVAL '30 days')::int AS active_users_30d
          FROM users GROUP BY tenant_id
        ),
        query_metrics AS (
          SELECT
            tenant_id,
            COUNT(*)::int AS total_queries,
            COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS queries_30d,
            COUNT(*) FILTER (WHERE unanswered_flag = TRUE)::int AS unanswered_queries,
            COUNT(*) FILTER (WHERE was_escalated = TRUE)::int AS escalated_queries,
            COALESCE(SUM(prompt_tokens + completion_tokens), 0)::bigint AS total_tokens,
            COALESCE(ROUND(SUM(estimated_cost_eur), 2), 0) AS llm_cost_eur,
            MAX(created_at) AS last_activity_at
          FROM query_logs GROUP BY tenant_id
        ),
        ack_metrics AS (
          SELECT tenant_id, COUNT(*)::int AS total_acknowledgments FROM acknowledgments GROUP BY tenant_id
        ),
        storage_metrics AS (
          SELECT
            dc.tenant_id,
            COUNT(DISTINCT dc.document_id)::int AS indexed_docs_count,
            COALESCE(SUM(pg_column_size(dc.embedding) + pg_column_size(dc.content)), 0) AS vector_bytes
          FROM document_chunks dc GROUP BY dc.tenant_id
        ),
        error_metrics AS (
          SELECT tenant_id, COALESCE(SUM(occurrences_count), 0)::int AS unresolved_errors
          FROM provider_error_logs WHERE resolved_at IS NULL GROUP BY tenant_id
        )
        SELECT
          t.id AS tenant_id,
          t.name AS client_name,
          t.slug,
          t.plan_tier,
          COALESCE(t.unlimited_custom_domains, false) AS unlimited_custom_domains,
          (COALESCE(sd.std_domains_count, 0) + COALESCE(cd.custom_domains_count, 0))::int AS total_active_domains,
          COALESCE(sd.std_domains_count, 0)::int AS standard_domains,
          COALESCE(cd.custom_domains_count, 0)::int AS custom_domains,
          COALESCE(um.active_accounts, 0)::int AS total_users,
          COALESCE(um.active_users_30d, 0)::int AS active_users_30d,
          COALESCE(qm.total_queries, 0)::int AS total_queries,
          COALESCE(qm.queries_30d, 0)::int AS queries_30d,
          COALESCE(qm.unanswered_queries, 0)::int AS unanswered_queries,
          COALESCE(qm.escalated_queries, 0)::int AS escalated_queries,
          COALESCE(am.total_acknowledgments, 0)::int AS total_acknowledgments,
          COALESCE(sm.indexed_docs_count, 0)::int AS indexed_docs,
          COALESCE(ROUND(COALESCE(sm.vector_bytes, 0) / 1048576.0, 2), 0) AS storage_mb,
          COALESCE(em.unresolved_errors, 0)::int AS unresolved_errors,
          COALESCE(qm.total_tokens, 0)::bigint AS total_tokens,
          COALESCE(qm.llm_cost_eur, 0) AS llm_cost_eur,
          qm.last_activity_at
        FROM tenants t
        LEFT JOIN std_domains sd ON sd.tenant_id = t.id
        LEFT JOIN custom_domains cd ON cd.tenant_id = t.id
        LEFT JOIN user_metrics um ON um.tenant_id = t.id
        LEFT JOIN query_metrics qm ON qm.tenant_id = t.id
        LEFT JOIN ack_metrics am ON am.tenant_id = t.id
        LEFT JOIN storage_metrics sm ON sm.tenant_id = t.id
        LEFT JOIN error_metrics em ON em.tenant_id = t.id
        ORDER BY qm.queries_30d DESC NULLS LAST, t.created_at DESC
      `);

    await client.query("COMMIT");

    return {
      generatedAt: new Date().toISOString(),
      global: globalRes.rows[0] || {},
      domains: domainsRes.rows || [],
      channels: channelsRes.rows || [],
      tenants: tenantsRes.rows || []
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

router.get("/stats", async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === "true";
    const now = Date.now();
    if (!forceRefresh && providerStatsCache.data && providerStatsCache.expiresAt > now) {
      return res.json({ ...providerStatsCache.data, cached: true });
    }
    const stats = await fetchProviderDashboardStats();
    providerStatsCache = { data: stats, expiresAt: now + PROVIDER_STATS_TTL_MS };
    return res.json({ ...stats, cached: false });
  } catch (err) {
    console.error("[provider/stats GET]", err);
    return res.status(500).json({ error: "Erreur calcul statistiques console provider" });
  }
});

module.exports = router;
