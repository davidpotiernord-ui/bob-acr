const express = require('express');
const db = require('../services/db');

const router = express.Router();

async function resolveOrCreateUser(client, tenantId, { user_id = null, user_email = null, full_name = null, department = null }) {
  if (user_id) {
    const uRes = await client.query(
      `SELECT id, email, full_name, department FROM users WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [user_id, tenantId]
    );
    return uRes.rows[0] || null;
  }
  if (!user_email || typeof user_email !== 'string' || !user_email.includes('@')) {
    return null;
  }
  const cleanEmail = user_email.trim().toLowerCase().slice(0, 255);
  const uRes = await client.query(
    `INSERT INTO users (tenant_id, email, full_name, department, role, auth_provider)
     VALUES ($1, $2, $3, $4, 'employee', 'sso')
     ON CONFLICT (tenant_id, email)
     DO UPDATE SET
       full_name = COALESCE(EXCLUDED.full_name, users.full_name),
       department = COALESCE(EXCLUDED.department, users.department)
     RETURNING id, email, full_name, department`,
    [
      tenantId,
      cleanEmail,
      full_name ? String(full_name).trim().slice(0, 255) : null,
      department ? String(department).trim().slice(0, 100) : null,
    ]
  );
  return uRes.rows[0] || null;
}

router.get('/acknowledgments', async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const result = await client.query(
      `SELECT
         a.id,
         a.document_id,
         d.title AS document_title,
         d.module_code,
         a.document_version,
         d.sha256_hash,
         a.user_id,
         u.email AS user_email,
         u.full_name,
         u.department,
         a.acknowledged_at,
         qs.last_passed AS qcm_passed,
         qs.last_answered_at AS qcm_answered_at,
         qs.reminded_at,
         qs.reminder_message
       FROM acknowledgments a
       JOIN documents d ON d.id = a.document_id
       JOIN users u ON u.id = a.user_id
       LEFT JOIN document_question_states qs
         ON qs.tenant_id = a.tenant_id AND qs.document_id = a.document_id AND qs.user_id = a.user_id
       WHERE a.tenant_id = $1 AND d.tenant_id = $1 AND u.tenant_id = $1
       ORDER BY a.acknowledged_at DESC`,
      [req.tenant.id]
    );

    await client.query('COMMIT');
    return res.json({
      status: 'ok',
      tenant: { id: req.tenant.id, name: req.tenant.name },
      acknowledgments: result.rows,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur GET /api/acknowledgments:', err.message);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to list acknowledgments',
    });
  } finally {
    client.release();
  }
});

router.get('/acknowledgments/follow-up', async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const result = await client.query(
      `SELECT
         d.id AS document_id,
         d.title AS document_title,
         d.module_code,
         d.version AS document_version,
         d.requires_acknowledgment,
         d.micro_question,
         u.id AS user_id,
         u.email AS user_email,
         u.full_name,
         u.department,
         a.acknowledged_at,
         qs.last_passed AS qcm_passed,
         qs.last_answered_at AS qcm_answered_at,
         qs.reminded_at,
         qs.reminder_message
       FROM documents d
       CROSS JOIN users u
       LEFT JOIN acknowledgments a
         ON a.tenant_id = d.tenant_id AND a.document_id = d.id AND a.user_id = u.id
       LEFT JOIN document_question_states qs
         ON qs.tenant_id = d.tenant_id AND qs.document_id = d.id AND qs.user_id = u.id
       WHERE d.tenant_id = $1
         AND u.tenant_id = $1
         AND (d.requires_acknowledgment = true OR COALESCE((d.micro_question->>'enabled')::boolean, false) = true)
       ORDER BY d.created_at DESC, u.email ASC`,
      [req.tenant.id]
    );

    await client.query('COMMIT');
    return res.json({
      status: 'ok',
      items: result.rows,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur GET /api/acknowledgments/follow-up:', err.message);
    return res.status(500).json({ status: 'error', message: 'Failed to load follow-up' });
  } finally {
    client.release();
  }
});

router.post('/acknowledgments/qcm-attempt', async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { document_id, selected_index, user_id = null, user_email = null, full_name = null, department = null } = req.body || {};
    const idx = Number(selected_index);
    if (!document_id || typeof document_id !== 'string') {
      return res.status(400).json({ status: 'error', message: 'Field "document_id" is required' });
    }
    if (!Number.isInteger(idx) || idx < 0 || idx > 2) {
      return res.status(400).json({ status: 'error', message: 'Field "selected_index" must be 0, 1 or 2' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const docRes = await client.query(
      `SELECT id, title, micro_question FROM documents WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [document_id, req.tenant.id]
    );
    if (docRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ status: 'error', message: 'Document not found for tenant' });
    }

    const user = await resolveOrCreateUser(client, req.tenant.id, { user_id, user_email, full_name, department });
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(400).json({ status: 'error', message: 'Valid user_id or user_email is required' });
    }

    const mq = docRes.rows[0].micro_question || {};
    const correctIdx = Number.isInteger(Number(mq.correct_index)) ? Number(mq.correct_index) : 0;
    const passed = idx === correctIdx;

    const stateRes = await client.query(
      `INSERT INTO document_question_states (
         tenant_id,
         document_id,
         user_id,
         last_passed,
         last_selected_index,
         last_answered_at,
         updated_at
       )
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       ON CONFLICT (tenant_id, document_id, user_id)
       DO UPDATE SET
         last_passed = EXCLUDED.last_passed,
         last_selected_index = EXCLUDED.last_selected_index,
         last_answered_at = NOW(),
         updated_at = NOW()
       RETURNING document_id, user_id, last_passed, last_answered_at`,
      [req.tenant.id, docRes.rows[0].id, user.id, passed, idx]
    );

    await client.query('COMMIT');

    return res.status(200).json({
      status: 'ok',
      passed,
      answered_at: stateRes.rows[0].last_answered_at,
      message: passed
        ? 'Réponse exacte, vous pouvez valider l\x27émargement.'
        : 'Réponse inexacte, relisez le passage concerné et réessayez',
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur POST /api/acknowledgments/qcm-attempt:', err.message);
    return res.status(500).json({ status: 'error', message: 'Failed to record QCM attempt' });
  } finally {
    client.release();
  }
});

router.post('/acknowledgments/remind', async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { document_id, user_id = null, user_email = null, message = null } = req.body || {};
    if (!document_id || typeof document_id !== 'string') {
      return res.status(400).json({ status: 'error', message: 'Field "document_id" is required' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const user = await resolveOrCreateUser(client, req.tenant.id, { user_id, user_email });
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(400).json({ status: 'error', message: 'Valid user_id or user_email is required' });
    }

    const reminderText =
      typeof message === 'string' && message.trim()
        ? message.trim().slice(0, 500)
        : 'Un document attend toujours votre validation.';

    const remRes = await client.query(
      `INSERT INTO document_question_states (
         tenant_id,
         document_id,
         user_id,
         reminded_at,
         reminder_message,
         updated_at
       )
       VALUES ($1, $2, $3, NOW(), $4, NOW())
       ON CONFLICT (tenant_id, document_id, user_id)
       DO UPDATE SET
         reminded_at = NOW(),
         reminder_message = EXCLUDED.reminder_message,
         updated_at = NOW()
       RETURNING document_id, user_id, reminded_at, reminder_message`,
      [req.tenant.id, document_id, user.id, reminderText]
    );

    await client.query('COMMIT');
    return res.status(200).json({
      status: 'ok',
      reminder: remRes.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur POST /api/acknowledgments/remind:', err.message);
    return res.status(500).json({ status: 'error', message: 'Failed to send reminder' });
  } finally {
    client.release();
  }
});

router.post('/acknowledgments', async (req, res) => {
  const client = await db.pool.connect();
  try {
    const {
      document_id,
      user_id = null,
      user_email = null,
      full_name = null,
      department = null,
    } = req.body || {};

    if (!document_id || typeof document_id !== 'string') {
      return res.status(400).json({ status: 'error', message: 'Field "document_id" is required' });
    }
    if (!user_id && (!user_email || typeof user_email !== 'string')) {
      return res.status(400).json({
        status: 'error',
        message: 'Either "user_id" or "user_email" is required',
      });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      req.tenant.id,
    ]);

    const docRes = await client.query(
      `SELECT id, title, module_code, version, sha256_hash, status, micro_question
       FROM documents
       WHERE id = $1 AND tenant_id = $2
       LIMIT 1`,
      [document_id, req.tenant.id]
    );

    if (docRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ status: 'error', message: 'Document not found for tenant' });
    }

    const doc = docRes.rows[0];
    const resolvedUser = await resolveOrCreateUser(client, req.tenant.id, { user_id, user_email, full_name, department });
    if (!resolvedUser) {
      await client.query('ROLLBACK');
      return res.status(404).json({ status: 'error', message: 'User not found for tenant' });
    }

    const qcmEnabled = Boolean(doc.micro_question && doc.micro_question.enabled);
    if (qcmEnabled) {
      const qState = await client.query(
        `SELECT last_passed
         FROM document_question_states
         WHERE tenant_id = $1 AND document_id = $2 AND user_id = $3
         LIMIT 1`,
        [req.tenant.id, doc.id, resolvedUser.id]
      );
      if (!qState.rows[0] || qState.rows[0].last_passed !== true) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          status: 'error',
          code: 'QCM_REQUIRED',
          message: 'Réponse exacte requise à la micro-question avant de valider l\x27émargement.',
        });
      }
    }

    const ackRes = await client.query(
      `INSERT INTO acknowledgments (
         tenant_id,
         document_id,
         user_id,
         document_version
       )
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id, user_id, document_version)
       DO UPDATE SET acknowledged_at = acknowledgments.acknowledged_at
       RETURNING id, document_id, user_id, document_version, acknowledged_at`,
      [req.tenant.id, doc.id, resolvedUser.id, doc.version]
    );

    await client.query('COMMIT');

    return res.status(201).json({
      status: 'ok',
      tenant: { id: req.tenant.id, name: req.tenant.name },
      acknowledgment: ackRes.rows[0],
      proof: {
        document_title: doc.title,
        module_code: doc.module_code,
        document_version: doc.version,
        sha256_hash: doc.sha256_hash,
        user_email: resolvedUser.email,
        full_name: resolvedUser.full_name,
        acknowledged_at: ackRes.rows[0].acknowledged_at,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur POST /api/acknowledgments:', err.message);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to record acknowledgment',
    });
  } finally {
    client.release();
  }
});

module.exports = router;
