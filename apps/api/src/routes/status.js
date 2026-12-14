const express = require('express');
const db = require('../services/db');

const router = express.Router();

router.get('/status', async (req, res) => {
  const c = db && db.pool && typeof db.pool.connect === "function" ? await db.pool.connect() : null;
  try {
    let tenantsCount = 0;
    let docsCount = 0;
    let queriesCount = 0;

    if (c) {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.provider_mode', 'on', true)");
      const [tenantsRes, docsRes, queriesRes] = await Promise.all([
        c.query('SELECT count(*)::int AS count FROM tenants'),
        c.query('SELECT count(*)::int AS count FROM documents'),
        c.query('SELECT count(*)::int AS count FROM query_logs'),
      ]);
      await c.query("COMMIT");
      tenantsCount = tenantsRes.rows[0].count;
      docsCount = docsRes.rows[0].count;
      queriesCount = queriesRes.rows[0].count;
    } else {
      const [tenantsRes, docsRes, queriesRes] = await Promise.all([
        db.query('SELECT count(*)::int AS count FROM tenants'),
        db.query('SELECT count(*)::int AS count FROM documents'),
        db.query('SELECT count(*)::int AS count FROM query_logs'),
      ]);
      tenantsCount = tenantsRes.rows[0].count;
      docsCount = docsRes.rows[0].count;
      queriesCount = queriesRes.rows[0].count;
    }

    res.json({
      status: 'ok',
      service: 'bob-api-gateway',
      counts: {
        tenants: tenantsCount,
        documents: docsCount,
        query_logs: queriesCount,
      },
    });
  } catch (err) {
    if (c) await c.query("ROLLBACK").catch(() => {});
    console.error('Erreur /api/status:', err.message);
    res.status(500).json({
      status: 'error',
      message: 'Failed to load status metrics',
    });
  } finally {
    if (c) c.release();
  }
});

module.exports = router;
