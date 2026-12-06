const express = require('express');
const requireAuth = require('./requireAuth');
const abs = require('../lib/absClient');
const router = express.Router();

// Hide the Recently Added books row when the audiobook backend is unconfigured.
router.get('/recently-added', requireAuth, async (req, res) => {
  if (!abs.isConfigured()) return res.json({ configured: false, items: [] });
  const backend = abs.backendName();
  try {
    res.json({ configured: true, backend, items: await abs.fetchRecentlyAdded() });
  } catch (err) {
    console.error(`${backend} recently added failed`, err.status || err.response?.status || '');
    res.status(502).json({ error: `Could not reach ${backend}` });
  }
});

// Proxy covers for signed-in viewers using the server-side credential.
router.get('/cover/:id', requireAuth, async (req, res) => {
  if (!abs.isConfigured()) return res.status(404).end();
  if (!abs.validCoverId(req.params.id)) return res.status(400).end();
  try {
    const { buffer, contentType } = await abs.fetchCover(req.params.id);
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  } catch (err) {
    res.status((err.status || err.response?.status) === 404 ? 404 : 502).end();
  }
});

module.exports = router;
