require('dotenv').config();
// Test copies (the `pr` branch deployment) set MARQUEE_SAFE_MODE=1: reads only, no outgoing
// changes, email or push. Must install before any module creates an axios instance.
require('./lib/safeMode').install();
// Global default timeout for every outbound axios call in the app (Plex,
// Tautulli, Overseerr, Sonarr, Radarr, Prowlarr, qBittorrent, SABnzbd, ...) —
// axios has no timeout by default, so a hung upstream previously left a
// request pending indefinitely. Must run before any other module gets a
// chance to call axios.create() (see lib/overseerrClient.js's adminClient),
// since axios.create() snapshots axios.defaults at call time. Any call site
// that already sets its own `timeout` (lib/mediaCache.js, lib/serviceHealth.js,
// the Sonarr/Radarr manual-import command polls) keeps overriding this, same
// as before.
require('axios').defaults.timeout = 15000;
const express = require('express');
const session = require('express-session');
const sqlite3 = require('sqlite3');
const SQLiteStore = require('connect-sqlite3')(session);
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
const { checkOrigin } = require('./lib/csrfOrigin');

const app = express();

app.set('trust proxy', 1); // needed for secure cookies to work when HTTPS is terminated by your reverse proxy

// Baseline hardening — cheap and worth having once this is reachable from the
// public internet rather than just the LAN.
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY'); // the sign-in page shouldn't be embeddable elsewhere
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// CSRF protection: the session cookie's sameSite:'lax' already stops browsers
// from attaching it to a cross-site POST/PUT/DELETE, but that's an implicit
// side effect of a cookie setting, not something the server itself verifies —
// this makes it explicit. Every state-changing request must carry an Origin
// header whose host matches the request's own Host header (works the same
// whichever hostname/port this is actually reached on — Cloudflare domain or
// direct LAN IP — no hardcoded origin to keep in sync).
// Exempt: Overseerr's own webhook, Uptime Kuma's own webhook, and the arr-health
// watchdog's alert ingest, all called server-to-server (never carry a browser
// Origin) and all already authenticated by their own shared secret — see
// routes/overseerr.js's /webhook, routes/uptimeKuma.js's /webhook, and
// routes/alerts.js's /ingest handlers.
const CSRF_EXEMPT_PATHS = new Set(['/api/overseerr/webhook', '/api/uptime-kuma/webhook', '/api/alerts/ingest']);
const CSRF_ERROR_MESSAGES = {
  missing: 'Missing Origin header',
  invalid: 'Invalid Origin header',
  mismatch: 'Cross-origin request blocked'
};
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (CSRF_EXEMPT_PATHS.has(req.path)) return next();

  const result = checkOrigin(req.headers.origin, req.headers.host);
  if (result === 'ok') return next();
  res.status(403).json({ error: CSRF_ERROR_MESSAGES[result] });
});

// Persists sessions to disk so the family isn't logged out on every
// `docker compose up -d --build` or container restart.
const sessionDbDir = process.env.SESSION_DB_DIR || '/app/data';
fs.mkdirSync(sessionDbDir, { recursive: true });
const sessionDb = new sqlite3.Database(path.join(sessionDbDir, 'sessions.sqlite'));

// Encrypts req.session.user.plexToken (the real Plex auth token) before it's
// written to sessions.sqlite — SQLiteStore.prototype.set/get pass the JS
// session object through directly (JSON.stringify/parse happens inside
// those methods, see node_modules/connect-sqlite3), so wrapping them here
// intercepts at exactly the plaintext-object boundary: encrypt right before
// the real set() serializes to disk, decrypt right after the real get()
// deserializes from disk. Everything in between — req.session in memory for
// the lifetime of a request — stays plaintext, so no other file needs to
// change. Only this one field is encrypted (field-level, not whole-session).
const sessionEncryption = require('./lib/sessionEncryption');
class EncryptedSessionStore extends SQLiteStore {
  set(sid, sess, fn) {
    const toStore = sess?.user?.plexToken
      ? { ...sess, user: { ...sess.user, plexToken: sessionEncryption.encrypt(sess.user.plexToken) } }
      : sess;
    super.set(sid, toStore, fn);
  }
  get(sid, fn) {
    super.get(sid, (err, sess) => {
      if (err || !sess?.user?.plexToken) return fn(err, sess);
      sess.user.plexToken = sessionEncryption.decrypt(sess.user.plexToken);
      fn(null, sess);
    });
  }
}

app.use(express.json());
app.use(cookieParser());
app.use(session({
  store: new EncryptedSessionStore({ db: sessionDb }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days — this is a family dashboard, not a bank
    // Only mark the cookie secure once you're actually accessing this over HTTPS
    // (i.e. through your reverse proxy). Testing directly at http://host:4000
    // needs this OFF, or the browser silently refuses to store the cookie
    // and you'll get signed out on every refresh.
    secure: process.env.COOKIE_SECURE === 'true'
  }
}));

// Durable, privacy-conscious audit trail for owner mutations. Capture the
// actor before the response finishes (logout can destroy the session), then
// write asynchronously after the final status code is known. Request bodies
// are deliberately never recorded — they may contain secrets or tokens.
const auditLog = require('./lib/auditLog');
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const context = auditLog.requestContext(req);
  const wasOwner = Boolean(req.session?.user?.isOwner);
  res.on('finish', () => {
    if (wasOwner) {
      auditLog.record({
        kind: 'admin', action: `${req.method} ${req.path}`, ...context,
        success: res.statusCode < 400, statusCode: res.statusCode,
      }).catch((err) => console.error('audit log write error:', err.message));
    } else if ((res.statusCode === 401 || res.statusCode === 403) && req.path.startsWith('/api/')) {
      auditLog.record({
        kind: 'security', action: 'access_denied', ...context,
        success: false, statusCode: res.statusCode,
        detail: { method: req.method, path: req.path },
      }).catch((err) => console.error('audit log write error:', err.message));
    }
  });
  next();
});

require('./lib/nowPlaying').start();
require('./lib/issueWatchdog').start();
if (require('./lib/safeMode').shouldStart('issueFixSweep')) require('./lib/issueFixSweep').start();
if (require('./lib/safeMode').shouldStart('recapReminder')) require('./lib/recapReminder').start();
if (require('./lib/safeMode').shouldStart('dbBackup')) require('./lib/dbBackup').start();
require('./lib/sceneReleases').start();
require('./lib/mediaCache').start();
require('./lib/diskSpaceHistory').start();
require('./lib/streamOrigins').start();
require('./lib/bookRequests').start();
require('./lib/bookSuggestions').start();
// One-shot, not a .start() scheduler like the above — see the function's own
// comment in lib/recapSendLog.js for why this has to run once at boot,
// before any real request can claim anything.
require('./lib/recapSendLog').reconcileAbandoned()
  .then((n) => { if (n) console.log(`[recapSendLog] reconciled ${n} abandoned send(s) from a previous run`); })
  .catch((err) => console.error('[recapSendLog] reconcile failed:', err.message));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/plex', require('./routes/plex'));
app.use('/api/tautulli', require('./routes/tautulli'));
app.use('/api/sonarr', require('./routes/sonarr'));
app.use('/api/radarr', require('./routes/radarr'));
app.use('/api/overseerr', require('./routes/overseerr'));
app.use('/api/downloads', require('./routes/downloads'));
app.use('/api/owner', require('./routes/owner'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/notice', require('./routes/notice'));
app.use('/api/prowlarr', require('./routes/prowlarr'));
app.use('/api/alerts', require('./routes/alerts'));
app.use('/api/uptime-kuma', require('./routes/uptimeKuma'));
app.use('/api/push', require('./routes/push'));
app.use('/api/recap', require('./routes/recap'));
app.use('/api/year-recap', require('./routes/yearRecap').createRouter());
app.use('/api/invite', require('./routes/invite'));
app.use('/api/scene-releases', require('./routes/sceneReleases'));
app.use('/api/collection-gaps', require('./routes/collectionGaps'));
app.use('/api/changelog', require('./routes/changelog'));
app.use('/api/scripts', require('./routes/scripts'));
app.use('/api/audiobooks', require('./routes/audiobooks'));
app.use('/api/comics', require('./routes/comics'));
app.use('/api/books', require('./routes/books'));
// Deliberately mounted outside /api — sw.js's fetch handler only skips
// caching requests under /api/, so keeping this bare lets the existing
// service worker start caching these client-side too, for free.
app.use('/img', require('./lib/mediaCache'));

// index.html carries a {{SITE_NAME}} placeholder so this same image can show a generic
// "Marquee" brand out of the box, or your own (e.g. via SITE_NAME=MyPlexHub in .env).
const siteName = process.env.SITE_NAME || 'Marquee';
// Pipe-separated so a deployment can brand the sign-in screen with its own personality
// without touching the code — the generic default is intentionally plain.
const taglines = (process.env.SITE_TAGLINES || 'Uplink to the home network.').split('|');
const taglinesJson = JSON.stringify(taglines).replace(/</g, '\\u003c');
// Cloudflare overrides our origin's Cache-Control for .js/.css with its own
// multi-hour edge TTL regardless of what we send — no-cache alone doesn't help.
// Busting the query string on every process start (i.e. every deploy) instead
// forces a real cache miss, since it's a URL Cloudflare has never cached before.
const assetVersion = String(Date.now());
// App icon set: public/icons/ by default, or public/icons/<SITE_ICON>/ for a deployment
// with its own (e.g. SITE_ICON=skyn3t). Each set lives at its own URL, so switching sets
// never gets stuck behind a cached copy of the other one (iOS keeps home-screen icons hard).
const iconSet = /^[a-z0-9-]+$/i.test(process.env.SITE_ICON || '') &&
  fs.existsSync(path.join(__dirname, 'public', 'icons', process.env.SITE_ICON, 'app-icon-512.png'))
  ? process.env.SITE_ICON : '';
const iconBase = '/icons/' + (iconSet ? iconSet + '/' : '');
// Footer branding — package.json's version is the single source of truth
// (bump it there, not here), year is computed once at startup rather than
// per-request since this is a long-running process, not a static site build.
const appVersion = require('./package.json').version;
const copyrightYear = String(new Date().getFullYear());
// siteName/taglinesJson/assetVersion are all fixed for the life of the process,
// so both the disk read and the placeholder substitution are redundant on every
// request — do each exactly once at startup and just serve the resulting string.
// (index.html/manifest.webmanifest are read synchronously here, at startup only,
// which is fine — nothing is serving traffic yet.)
const renderedHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8')
  .replaceAll('{{SITE_NAME}}', siteName)
  .replace('{{TAGLINES_JSON}}', taglinesJson)
  .replaceAll('{{ASSET_VERSION}}', assetVersion)
  .replaceAll('{{APP_VERSION}}', appVersion)
  .replaceAll('{{COPYRIGHT_YEAR}}', copyrightYear)
  .replaceAll('{{VAPID_PUBLIC_KEY}}', process.env.VAPID_PUBLIC_KEY || '')
  .replaceAll('{{ICON_BASE}}', iconBase);
const renderedManifest = fs.readFileSync(path.join(__dirname, 'public', 'manifest.webmanifest'), 'utf8')
  .replaceAll('{{SITE_NAME}}', siteName)
  .replaceAll('{{ICON_BASE}}', iconBase);
// sw.js only needs the icon path filled in (notification icon/badge).
const renderedSw = fs.readFileSync(path.join(__dirname, 'public', 'sw.js'), 'utf8')
  .replaceAll('{{ICON_BASE}}', iconBase);
// Owner-only control center — a separate page (not just a hidden panel) so
// it can grow without crowding the shared family dashboard. Actual access
// control happens server-side on every /api/owner, /api/*/queue,
// /api/*/releases, etc. route (requireAuth + requireOwner) — this page is
// just a shell, same as index.html.
// VAPID_PUBLIC_KEY is also templated into index.html above — Web Push is no
// longer owner-only (see routes/push.js/lib/pushNotify.js's notifyUser()),
// unlike the original family-wide version this replaces (removed entirely in
// v1.5.0 for going unused; that history is why subscriptions are scoped
// per-user this time, not a blind resurrection of the old broadcast-to-all).
let renderedAdminHtml = fs.readFileSync(path.join(__dirname, 'public', 'admin.html'), 'utf8')
  .replaceAll('{{SITE_NAME}}', siteName)
  .replaceAll('{{ASSET_VERSION}}', assetVersion)
  .replaceAll('{{APP_VERSION}}', appVersion)
  .replaceAll('{{COPYRIGHT_YEAR}}', copyrightYear)
  .replaceAll('{{VAPID_PUBLIC_KEY}}', process.env.VAPID_PUBLIC_KEY || '')
  .replaceAll('{{ICON_BASE}}', iconBase);
// Stream Origins (CH.11) is owner-configurable from Settings -> Privacy &
// Visibility (PRIVACY_ORIGINS_ENABLED, default on) — stripped out of the page
// entirely here rather than just hidden client-side, so a disabled deployment
// never ships the map/legend markup or its originsWorldPath.js coastline-data
// script at all. renderedAdminHtml is only built once at startup (see comment
// above), and saving any Settings tab already restarts the container, so
// toggling this takes effect on the very next save with no separate reload path.
if (process.env.PRIVACY_ORIGINS_ENABLED === 'false') {
  renderedAdminHtml = renderedAdminHtml
    .replace(/<section class="card span4" id="panel-origins"[^>]*>[\s\S]*?<\/section>\s*/, '')
    .replace(/<script src="originsWorldPath\.js\?v=[^"]*"><\/script>\s*/, '');
}

app.get('/', (req, res) => {
  // Always revalidate the page shell itself, so it picks up the new asset
  // version immediately rather than also being stuck on a stale cached copy.
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(renderedHtml);
});
const renderedYearRecap = fs.readFileSync(path.join(__dirname, 'public', 'year-recap.html'), 'utf8')
  .replaceAll('{{ASSET_VERSION}}', assetVersion);
app.get('/year-recap.html', (req, res) => {
  res.set('Cache-Control', 'no-cache').type('html').send(renderedYearRecap);
});
app.get('/admin', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(renderedAdminHtml);
});
// Same {{SITE_NAME}} templating as index.html, so an installed PWA's home-screen
// label matches whatever this deployment is branded as instead of the generic
// default baked into the static file.
app.get('/manifest.webmanifest', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/manifest+json').send(renderedManifest);
});

app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').send(renderedSw);
});

app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  setHeaders: (res, filePath) => {
    const base = path.basename(filePath);
    // sw.js is the one script that never gets the ?v= cache-buster (it's
    // registered as a bare navigator.serviceWorker.register('sw.js') — see
    // app.js) since the browser's own update-check semantics depend on
    // actually refetching it, not us fingerprinting the URL. Caching it
    // long-lived would mean a future SW update never reaches clients within
    // that window, so it stays no-cache regardless of the .js rule below.
    if (base === 'sw.js') return res.set('Cache-Control', 'no-cache');
    // Icons and fonts are unversioned (no ?v= cache-buster) but also change
    // rarely and deliberately — a long cache is a real win for repeat visits
    // without meaningfully risking staleness.
    if (filePath.includes(`${path.sep}icons${path.sep}`) || filePath.includes(`${path.sep}fonts${path.sep}`)) {
      return res.set('Cache-Control', 'public, max-age=604800');
    }
    // Everything else that's actually a bundle (app.js, admin.js, shared.js,
    // style.css, fonts.css) gets a fresh ?v=<deploy timestamp> on every
    // restart (see assetVersion above) — the URL itself changes on deploy,
    // so the response body at any given URL is genuinely immutable forever.
    if (/\.(js|css)$/.test(base)) {
      return res.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    res.set('Cache-Control', 'no-cache');
  }
}));

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`${siteName} running on :${port}`));
