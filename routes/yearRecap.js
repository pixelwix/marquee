const express = require('express');
const axios = require('axios');
const sharp = require('sharp');
const requireAuth = require('./requireAuth');
const requireOwner = require('./requireOwner');
const safeMode = require('../lib/safeMode');
const auditLog = require('../lib/auditLog');
const sendLog = require('../lib/recapSendLog');
const unsubscribes = require('../lib/recapUnsubscribes');
const mailer = require('../lib/mailer');
const { DEFAULT_SETTINGS, parseSettings, isOpen, edition } = require('../lib/yearRecap');
const source = require('../lib/yearRecapSource');
const { announcement, verifyArt, sendAnnouncement, posterPlaceholder, posterPath } = require('../lib/yearRecapEmail');

const SETTINGS_FILE = 'year-recap-settings.json';
const firstName = name => String(name || '').trim().split(/\s+/)[0];
function collage(profile) {
  const titles = [profile?.show, ...(profile?.movies || [])].filter(Boolean);
  const available = titles.filter(title => title.inLibrary);
  return (available.length ? available : titles).slice(0, 3);
}

const imageUrl = thumb => posterPath(thumb) && /\/thumb\/\d+$/.test(thumb) ? '/api/plex/image?path=' + encodeURIComponent(thumb) : null;

function poster(item) {
  const primary = imageUrl(item.thumb);
  const history = imageUrl(item.historyThumb);
  return { title: item.title, poster: primary || history, backupPoster: primary !== history ? history : null };
}

function storyFor(data, id, name, settings, greeting) {
  const profile = data.profiles[id] || { plays: 0, seconds: 0, movies: [] };
  const title = item => item && ({
    ...poster(item), plays: item.plays, seconds: item.seconds,
  });
  return {
    year: data.year, asOf: data.asOf, close: settings.close, name, greeting,
    plays: profile.plays, seconds: profile.seconds, show: title(profile.show), movies: profile.movies.map(title),
    genres: profile.genres, genresPartial: profile.genresPartial, split: profile.split, records: profile.records, habits: profile.habits,
    rank: profile.rank, requests: profile.requests, requestsUnavailable: data.requestsUnavailable, server: data.server,
  };
}

function createRouter({
  read = source.readJson, write = source.writeJson, snapshot = source.snapshotService(),
  getUsers = source.fetchUsers, getName = source.fetchServerName, now = () => new Date(),
  send = mailer.sendEmail, configured = mailer.emailConfigured, log = sendLog,
  isUnsubscribed = unsubscribes.isUnsubscribed, isSafe = safeMode.enabled, audit = auditLog.record,
} = {}) {
  const router = express.Router();
  const settings = () => read(SETTINGS_FILE, DEFAULT_SETTINGS);
  const owner = [requireAuth, requireOwner];
  let cachedUsers;
  let usersExpire = 0;
  function previewDirectory() {
    if (+now() >= usersExpire) {
      usersExpire = +now() + 5 * 60000;
      cachedUsers = getUsers().catch(error => {
        usersExpire = 0;
        throw error;
      });
    }
    return cachedUsers;
  }
  let cachedName;
  let nameExpires = 0;
  async function nameFor(config) {
    if (config.name) return config.name;
    if (+now() >= nameExpires) {
      nameExpires = +now() + 3600000;
      cachedName = getName().catch(() => {
        nameExpires = +now() + 60000;
        return null;
      });
    }
    return await cachedName || 'Plex';
  }

  function route(handler) {
    return (req, res) => Promise.resolve(handler(req, res)).catch(() => {
      console.error('Year recap request failed:', req.method, req.route.path);
      if (!res.headersSent) res.status(503).json({ error: 'Year recap is temporarily unavailable.' });
    });
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/availability', requireAuth, route(async (req, res) => {
    const config = await settings();
    if (!isOpen(config, now())) return res.sendStatus(404);
    const { data, refreshing } = await snapshot(config);
    const personal = data?.profiles[String(req.session.user.id)];
    res.json({
      name: await nameFor(config), year: edition(config, now()).year, open: config.open, close: config.close,
      asOf: data?.asOf, refreshing, posters: collage(personal).map(poster),
    });
  }));

  async function story(req, res, id, config, greeting) {
    const { data, refreshing, failed } = await snapshot(config);
    if (data) return res.json(storyFor(data, id, await nameFor(config), config, greeting));
    const message = failed ? 'Viewing history is temporarily unavailable.' : 'Preparing your viewing history…';
    res.status(refreshing ? 202 : 503).json({ error: message });
  }

  router.get('/story', requireAuth, route(async (req, res) => {
    const config = await settings();
    if (!isOpen(config, now())) return res.sendStatus(404);
    if (Object.keys(req.query).length) return res.sendStatus(400);
    const user = req.session.user;
    return story(req, res, String(user.id), config, firstName(user.username));
  }));

  router.get('/owner/settings', ...owner, route(async (req, res) => {
    const config = await settings();
    res.json({ ...config, displayName: await nameFor(config), active: isOpen(config, now()), ownId: String(req.session.user.id) });
  }));

  router.put('/owner/settings', ...owner, route(async (req, res) => {
    let config;
    try {
      config = parseSettings(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    await write(SETTINGS_FILE, config);
    res.json({ ...config, displayName: await nameFor(config), active: isOpen(config, now()) });
  }));

  router.get('/owner/viewers', ...owner, route(async (req, res) => {
    const ownId = String(req.session.user.id);
    const viewers = new Map();
    for (const user of await previewDirectory()) {
      const id = String(user.user_id);
      if (id === ownId || viewers.has(id)) continue;
      const name = user.friendly_name?.trim() || user.username?.trim() || id;
      viewers.set(id, { id, name });
    }
    res.json({ viewers: [...viewers.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) });
  }));

  const previewAudit = new Map();
  router.get('/owner/preview/:id', ...owner, route(async (req, res) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id)) return res.sendStatus(400);
    const own = id === String(req.session.user.id);
    const exists = own || (await previewDirectory()).some(user => String(user.user_id) === id);
    if (!exists) return res.sendStatus(404);
    const actor = String(req.session.user.id);
    const previous = previewAudit.get(actor);
    if (req.query.poll !== '1' || previous?.id !== id || +now() - previous.at >= 60000) {
      await audit({
        kind: 'admin', action: 'year_recap_preview', ...auditLog.requestContext(req), detail: { userId: id },
      });
      previewAudit.set(actor, { id, at: +now() });
    }
    return story(req, res, id, await settings(), own ? firstName(req.session.user.username) : undefined);
  }));

  const periodKey = config => 'year-recap:' + config.open.slice(0, 4);
  const fingerprint = config => JSON.stringify(config);
  let batch = null;
  router.get('/owner/delivery', ...owner, route(async (req, res) => {
    const config = await settings();
    const states = [...(await log.statusFor(periodKey(config))).values()];
    const totals = { sent: 0, sending: 0, failed: 0 };
    for (const entry of states) totals[entry.status]++;
    res.json({ ...totals, active: isOpen(config, now()), running: Boolean(batch), tested: req.session.yearRecapTest === fingerprint(config) });
  }));

  router.post('/owner/test-email', ...owner, route(async (req, res) => {
    if (isSafe() || !configured()) return res.status(409).json({ error: 'Recap email sending is unavailable.' });
    const config = await settings();
    const id = String(req.session.user.id);
    const user = (await getUsers()).find(item => String(item.user_id) === id);
    if (!user?.email || await isUnsubscribed(id)) {
      return res.status(409).json({ error: 'Your account needs an email address and an active recap subscription.' });
    }
    const { data } = await snapshot(config);
    if (!data) return res.status(202).json({ error: 'Preparing the edition. Try the test again when the story is ready.' });
    await send({
      to: user.email, ...announcement({
        userId: id, name: await nameFor(config), open: config.open, close: config.close,
        asOf: data.asOf, greeting: firstName(req.session.user.username), posters: config.enabled ? collage(data.profiles[id]) : [], test: true,
      }),
    });
    req.session.yearRecapTest = fingerprint(config);
    res.json({ sent: true });
  }));

  router.post('/owner/announce', ...owner, route(async (req, res) => {
    if (isSafe() || !configured()) return res.status(409).json({ error: 'Recap email sending is unavailable.' });
    if (req.body?.confirm !== true) return res.status(400).json({ error: 'Confirm the announcement before sending.' });
    const config = await settings();
    if (!isOpen(config, now()) || req.session.yearRecapTest !== fingerprint(config)) {
      return res.status(409).json({ error: 'Open the edition and send yourself a test with these settings first.' });
    }
    const { data } = await snapshot(config);
    if (!data) return res.status(409).json({ error: 'Viewing history is still preparing.' });
    const name = await nameFor(config);
    const users = (await getUsers()).filter(user => user.email && data.profiles[String(user.user_id)]?.plays);
    if (batch) return res.status(409).json({ error: 'Announcement already in progress.' });
    batch = sendAnnouncement({
      users, periodKey: periodKey(config), actor: req.session.user.id, log, isUnsubscribed,
      active: async () => !isSafe() && fingerprint(await settings()) === fingerprint(config) && isOpen(config, now()),
      deliver: user => send({
        to: user.email, ...announcement({
          userId: user.user_id, name, open: config.open, close: config.close, asOf: data.asOf,
          greeting: firstName(user.friendly_name || user.username),
          posters: collage(data.profiles[String(user.user_id)]),
        }),
      }),
    }).catch(() => console.error('Year recap announcement batch interrupted')).finally(() => { batch = null; });
    res.status(202).json({ started: true });
  }));

  const artCache = new Map();
  router.get('/art/:key.jpg', route(async (req, res) => {
    const key = req.params.key;
    const fields = { title: req.query.t, thumb: req.query.p, backup: req.query.b };
    if (!verifyArt(key, req.query.s, fields) || !(await settings()).enabled) return res.sendStatus(404);
    for (const img of new Set([fields.thumb, fields.backup, key !== '0' && '/library/metadata/' + key + '/thumb'])) {
      if (!img) continue;
      try {
        if (!artCache.has(img)) {
          const { data } = await axios.get(`${process.env.PLEX_SERVER_URL}${img}`, {
            headers: { 'X-Plex-Token': process.env.PLEX_ADMIN_TOKEN },
            responseType: 'arraybuffer', timeout: 5000, maxContentLength: 3000000,
          });
          artCache.set(img, await sharp(data).resize(240, 360, { fit: 'cover' }).jpeg({ quality: 80 }).toBuffer());
          if (artCache.size > 80) artCache.delete(artCache.keys().next().value);
        }
        return res.type('jpeg').send(artCache.get(img));
      } catch {
        // Try the remaining history or library thumb before drawing the title.
      }
    }
    const fallback = await posterPlaceholder(fields.title);
    res.type('jpeg').send(fallback);
  }));

  return router;
}

module.exports = { createRouter, storyFor };
