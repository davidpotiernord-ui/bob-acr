const crypto = require('crypto');
const express = require('express');
const db = require('../services/db');
const { embedText } = require('../services/llm');
const { logProviderError } = require('../services/errorLogger');

const router = express.Router();

function normalizeMicroQuestion(raw) {
  if (!raw || typeof raw !== "object") {
    return { enabled: false, question: "", options: ["", "", ""], correct_index: 0 };
  }
  const enabled = Boolean(raw.enabled);
  const question = String(raw.question || "").trim().slice(0, 500);
  const rawOpts = Array.isArray(raw.options) ? raw.options : [];
  const options = [0, 1, 2].map((i) => String(rawOpts[i] ?? "").trim().slice(0, 300));
  const idx = Number(raw.correct_index);
  const correct_index = Number.isInteger(idx) && idx >= 0 && idx <= 2 ? idx : 0;
  if (enabled) {
    if (!question) {
      return { error: "L'intitulé de la micro-question est requis quand elle est activée." };
    }
    if (options.some((o) => !o)) {
      return { error: "Les 3 propositions du QCM sont requises quand la micro-question est activée." };
    }
  }
  return {
    value: {
      enabled,
      question,
      options,
      correct_index,
    },
  };
}


function toVector1536Literal(embedding) {
  const targetDim = 1536;
  const arr = Array.isArray(embedding) ? embedding.slice(0, targetDim) : [];
  while (arr.length < targetDim) {
    arr.push(0);
  }
  return `[${arr.map((n) => Number(n) || 0).join(',')}]`;
}

function chunkText(rawText, maxLen = 900, overlap = 120) {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buffer = '';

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

router.get('/documents', async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const result = await client.query(
      `SELECT
         d.id,
         d.module_code,
         d.title,
         d.version,
         d.sha256_hash,
         d.status,
         d.audience_scope,
         d.requires_acknowledgment,
         d.micro_question,
         d.file_url,
         d.is_shared_base,
         d.published_at,
         d.created_at,
         COUNT(c.id)::int AS chunk_count
       FROM documents d
       LEFT JOIN document_chunks c ON c.document_id = d.id
       WHERE d.tenant_id = $1
       GROUP BY d.id
       ORDER BY d.created_at DESC`,
      [req.tenant.id]
    );

    await client.query('COMMIT');
    return res.json({
      status: 'ok',
      tenant: { id: req.tenant.id, name: req.tenant.name },
      documents: result.rows,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur GET /api/documents:', err.message);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to list documents',
    });
  } finally {
    client.release();
  }
});

router.post('/documents', async (req, res) => {
  if (req.apiKeyRole !== 'admin') {
    return res.status(403).json({ status: 'error', message: 'Droits administrateur requis pour publier un document.' });
  }
  const client = await db.pool.connect();
  try {
    const {
      title,
      module_code,
      content,
      version = '1.0',
      status = 'published',
      audience_scope = 'all',
      requires_acknowledgment = false,
      micro_question = null,
      file_url = null,
    } = req.body || {};

    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ status: 'error', message: 'Field "title" is required' });
    }
    if (!module_code || typeof module_code !== 'string' || !module_code.trim()) {
      return res.status(400).json({ status: 'error', message: 'Field "module_code" is required' });
    }
    if (!content || typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ status: 'error', message: 'Field "content" is required' });
    }

    const mqCheck = normalizeMicroQuestion(micro_question);
    if (mqCheck.error) {
      return res.status(400).json({ status: "error", message: mqCheck.error });
    }
    const cleanMicroQuestion = mqCheck.value;
    const cleanTitle = title.trim().slice(0, 255);
    const cleanModule = module_code.trim().slice(0, 50);
    const cleanDomain = cleanModule.startsWith('custom_') ? cleanModule : null;

    let cleanFileUrl = null;
    if (file_url !== null && file_url !== undefined && String(file_url).trim() !== "") {
      try {
        const parsed = new URL(String(file_url).trim());
        if (!["http:", "https:"].includes(parsed.protocol)) {
          return res.status(400).json({ status: "error", message: "Invalid file_url protocol" });
        }
        cleanFileUrl = parsed.toString().slice(0, 1000);
      } catch {
        return res.status(400).json({ status: "error", message: "Invalid file_url format" });
      }
    }

    if (cleanModule.startsWith('custom_')) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [req.tenant.id]);
      const domRes = await client.query(
        'SELECT code FROM tenant_domains WHERE tenant_id = $1 AND code = $2 AND active = true LIMIT 1',
        [req.tenant.id, cleanModule]
      );
      await client.query("COMMIT");
      if (domRes.rowCount === 0) {
        return res.status(400).json({
          status: 'error',
          message: 'Unknown or inactive custom domain for this tenant',
        });
      }
    }
    const cleanVersion = String(version).trim().slice(0, 50) || '1.0';
    const cleanStatus = ['draft', 'published', 'archived'].includes(status) ? status : 'published';
    const cleanContent = content.trim();
    if (cleanContent.length > 150000) {
      return res.status(400).json({
        status: 'error',
        message: 'Le contenu du document dépasse la limite autorisée (150000 caractères).',
      });
    }

    const sha256Hash = crypto.createHash('sha256').update(cleanContent, 'utf8').digest('hex');
    const chunks = chunkText(cleanContent);

    if (chunks.length === 0) {
      return res.status(400).json({ status: 'error', message: 'Document content produced no chunks' });
  }
    const MAX_CHUNKS_PER_DOC = 120;
    const MAX_CHUNK_CHARS = 4000;
    if (chunks.length > MAX_CHUNKS_PER_DOC) {
      return res.status(400).json({ status: 'error', message: `Document exceeds max chunks (${MAX_CHUNKS_PER_DOC})` });
    }
    if (chunks.some((c) => typeof c === 'string' && c.length > MAX_CHUNK_CHARS)) {
      return res.status(400).json({ status: 'error', message: `Chunk exceeds max length (${MAX_CHUNK_CHARS})` });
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

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const publishedAt = cleanStatus === 'published' ? new Date().toISOString() : null;

    const docRes = await client.query(
      `INSERT INTO documents (
         tenant_id,
         is_shared_base,
         module_code,
         title,
         version,
         sha256_hash,
         cleanFileUrl,
         status,
         audience_scope,
         requires_acknowledgment,
         micro_question,
         published_at
       )
       VALUES ($1, false, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
       RETURNING id, module_code, title, version, sha256_hash, status, requires_acknowledgment, micro_question, published_at, created_at`,
      [
        req.tenant.id,
        cleanModule,
        cleanTitle,
        cleanVersion,
        sha256Hash,
        file_url,
        cleanStatus,
        String(audience_scope).slice(0, 100),
        Boolean(requires_acknowledgment),
        JSON.stringify(cleanMicroQuestion),
        publishedAt,
      ]
    );

    const createdDoc = docRes.rows[0];

    for (const chunk of embeddedChunks) {
      await client.query(
        `INSERT INTO document_chunks (
           document_id,
           tenant_id,
           is_shared_base,
           module_code,
           domain_id,
           chunk_index,
           content,
           page_number,
           embedding
         )
         VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8::vector(1536))`,
        [
          createdDoc.id,
          req.tenant.id,
          cleanModule,
          cleanDomain,
          chunk.index,
          chunk.content,
          chunk.index + 1,
          chunk.vectorLiteral,
        ]
      );
    }

    await client.query('COMMIT');

    return res.status(201).json({
      status: 'ok',
      tenant: { id: req.tenant.id, name: req.tenant.name },
      document: createdDoc,
      chunks_indexed: embeddedChunks.length,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur POST /api/documents:', err.message);
    await logProviderError({
      tenantId: req.tenant?.id || null,
      category: 'embedding_ingestion',
      severity: 'error',
      errorCode: err.code || 'EMBEDDING_INGESTION_FAIL',
      httpStatus: 500,
      summary: err.message || 'Échec découpage ou vectorisation documentaire',
      endpoint: 'POST /api/documents',
      recommendedAction: 'Vérifier MISTRAL_API_KEY, le format du texte et la dimension pgvector(1536).',
    });
    return res.status(500).json({
      status: 'error',
      message: 'Failed to ingest document',
    });
  } finally {
    client.release();
  }
});

module.exports = router;
