const express = require('express');
const axios = require('axios');
const requireAuth = require('./requireAuth');
const requireOwner = require('./requireOwner');
const rateLimit = require('express-rate-limit');
const auditLog = require('../lib/auditLog');
const safeMode = require('../lib/safeMode');
const indexerTest = require('../lib/indexerTest');
const router = express.Router();

const testLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 30,
  message: 'Too many indexer tests — try again in a few minutes.'
});

// Prowlarr only lists indexers that have ever failed in /indexerstatus (a
// healthy indexer simply has no entry there at all) — cross-referencing the
// two is what actually answers "which of my indexers are broken right now."
router.get('/indexers', requireAuth, requireOwner, async (req, res) => {
  try {
    const headers = { 'X-Api-Key': process.env.PROWLARR_API_KEY };
    const [{ data: indexers }, { data: statuses }] = await Promise.all([
      axios.get(`${process.env.PROWLARR_URL}/api/v1/indexer`, { headers }),
      axios.get(`${process.env.PROWLARR_URL}/api/v1/indexerstatus`, { headers })
    ]);
    const now = Date.now();
    const statusById = new Map(statuses.map(s => [s.indexerId, s]));
    const results = indexers
      .map(i => {
        const status = statusById.get(i.id);
        const disabledTill = status?.disabledTill ? new Date(status.disabledTill).getTime() : null;
        const failing = !!(disabledTill && disabledTill > now);
        return {
          id: i.id,
          name: i.name,
          protocol: i.protocol,
          healthy: i.enable && !failing,
          reason: !i.enable ? 'Disabled' : failing ? (status.mostRecentFailure || 'Failing') : null
        };
      })
      .sort((a, b) => Number(a.healthy) - Number(b.healthy));
    res.json(results);
  } catch (err) {
    console.error('prowlarr indexers error:', err.code || err.response?.status, err.message);
    res.status(502).json({ error: 'Could not reach Prowlarr' });
  }
});

// Runs the built-in indexer test in Prowlarr, Sonarr and Radarr. Changes nothing
// except each app's own failure flag. Refused in safe mode like other acting routes.
router.post('/indexers/:id/test', requireAuth, requireOwner, testLimiter, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid indexer id' });
  if (safeMode.enabled()) return res.status(403).json({ error: 'Indexer tests are disabled in safe mode' });
  try {
    const out = await indexerTest.testIndexer(id);
    if (!out) return res.status(404).json({ error: 'Indexer not found' });
    auditLog.record({ kind: 'admin', action: 'POST /api/prowlarr/indexers/:id/test', actorId: req.session.user.id,
      actorName: req.session.user.username, success: true, statusCode: 200,
      detail: { indexerId: id, indexer: out.name, results: out.results.map(r => ({ app: r.app, ok: r.ok })) },
      ...auditLog.requestContext(req) })
      .catch((err) => console.error('audit log write error:', err.message));
    res.json(out);
  } catch (err) {
    console.error('prowlarr indexer test error:', err.code || err.response?.status);
    res.status(502).json({ error: 'Could not reach Prowlarr' });
  }
});

module.exports = router;
