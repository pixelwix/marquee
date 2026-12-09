const express = require('express');
const requireAuth = require('./requireAuth');
const comics = require('../lib/comicsLibrary');
const bookOrbit = require('../lib/bookOrbitClient');
const router = express.Router();

// "New in Comics" tile. Hidden (configured:false) unless BOOKORBIT_COMICS_LIBRARY_ID is set.
router.get('/recently-added', requireAuth, async (req, res) => {
  if (!comics.isConfigured()) return res.json({ configured: false, items: [] });
  try {
    res.json({ configured: true, items: await comics.fetchRecent() });
  } catch (err) {
    console.error('comics recently added failed', err.status || '');
    res.status(502).json({ error: 'Could not reach BookOrbit' });
  }
});

// Covers are proxied so the BookOrbit API key never reaches the browser.
router.get('/cover/:id', requireAuth, async (req, res) => {
  if (!comics.isConfigured()) return res.status(404).end();
  if (!bookOrbit.validId(req.params.id)) return res.status(400).end();
  try {
    const { buffer, contentType } = await bookOrbit.fetchCover(req.params.id);
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  } catch (err) {
    res.status(err.status === 404 ? 404 : 502).end();
  }
});

module.exports = router;
