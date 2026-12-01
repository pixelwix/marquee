// Standalone, loopback-only fixture. Uses its own router and in-memory state.
if (process.env.NODE_ENV === 'production') throw new Error('Year recap fixtures are for development only.');

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DEFAULT_SETTINGS, compute, edition } = require('../lib/yearRecap');
const { createRouter } = require('../routes/yearRecap');
const { announcement, verifyArt, posterPlaceholder } = require('../lib/yearRecapEmail');

process.env.SESSION_SECRET = randomBytes(32).toString('hex');

const app = express();
const port = Number(process.env.YEAR_RECAP_FIXTURE_PORT || 4100);
const asOf = '2026-12-20';
const missingPoster = process.env.YEAR_RECAP_FIXTURE_MISSING_POSTER;
const root = path.join(__dirname, '..', 'public');
const clock = () => new Date((process.env.YEAR_RECAP_FIXTURE_DAY || '2026-12-20') + 'T18:00:00');
let settings = { ...DEFAULT_SETTINGS, enabled: true, name: process.env.YEAR_RECAP_FIXTURE_NAME || 'Beacon Cinema' };
const users = ['Avery Vale', 'Morgan Finch', 'Juniper Reed', 'Rowan Lake', 'Sasha Brook']
  .map((friendly_name, index) => ({ user_id: index + 1, friendly_name }));
const titles = [
  ['101', process.env.YEAR_RECAP_FIXTURE_SHOW || 'Lanterns of Low Harbor', 'episode', 'Mystery'],
  ['102', 'The Indigo Railway', 'movie', 'Drama'],
  ['103', 'Somewhere in the Signal', 'movie', 'Science fiction'],
  ['104', 'Rooftops at Midnight', 'movie', 'Drama'],
  ['105', 'Orbit of Paper', 'movie', 'Science fiction'],
  ['106', 'A Door in the Snow', 'movie', 'Mystery'],
  ['107', 'Station After Dusk', 'episode', 'Adventure'],
];
const meta = Object.fromEntries(titles.map(([key, title, type, genre]) => [key, {
  title, genres: [genre], section: key === '107' ? '3' : type === 'movie' ? '1' : '2',
  thumb: '/library/metadata/' + key + '/thumb/1',
}]));
const rows = [];
function play(user_id, index, entry, duration) {
  const [key, title, media_type] = titles[entry];
  rows.push({
    row_id: rows.length + 1, user_id, media_type,
    rating_key: media_type === 'movie' ? key : key + index,
    grandparent_rating_key: media_type === 'episode' ? key : undefined,
    title, grandparent_title: title, duration,
    date: +new Date(2026, 9, 10 + (index % 9), 21 + (index % 3), index % 60) / 1000,
  });
}
for (let n = 0; n < 426; n++) play(1, n, Math.floor(n / 13) % titles.length, 2600 + n % 300);
for (let n = 0; n < 200; n++) play(2, n, n % titles.length, 3600);
for (let n = 0; n < 160; n++) play(3, n, n % titles.length, 2500);
for (let n = 0; n < 6; n++) play(4, n, 1, 4200);

app.use(express.json());
app.use((req, res, next) => {
  req.session = { user: { id: 1, username: 'Example Viewer', isOwner: true } };
  next();
});
app.get('/api/year-recap/art/:key.jpg', async (req, res) => {
  const { key } = req.params;
  if (!meta[key] || !verifyArt(key, req.query.s, { title: req.query.t, thumb: req.query.p, backup: req.query.b })) return res.sendStatus(404);
  if (key === missingPoster) return res.type('jpeg').send(await posterPlaceholder(req.query.t));
  return sendPoster(res, key);
});
app.use('/api/year-recap', createRouter({
  read: async () => settings,
  write: async (file, data) => { settings = data; },
  snapshot: async config => {
    const range = edition(config, clock());
    const made = {
      id: 80, createdAt: '2026-09-01T10:00:00Z', requestedBy: { plexId: 1 },
      media: { ratingKey: '102', mediaType: 'movie' },
    };
    const stats = compute(rows, meta, {
      range, animeSection: '3', requests: [made],
      firstPlays: new Map([['102', { at: +new Date(2026, 9, 10, 21), userId: '1' }]]),
    });
    return { data: { ...stats, asOf, year: range.year } };
  },
  getName: async () => 'Beacon Cinema',
  getUsers: async () => users,
  now: clock,
  audit: async () => {},
  isSafe: () => true,
  log: { statusFor: async () => new Map() },
}));

app.get('/api/plex/image', (req, res) => {
  const key = /^\/library\/metadata\/(10[1-7])\/thumb\/1$/.exec(req.query.path)?.[1];
  if (!key || key === missingPoster) return res.sendStatus(404);
  return sendPoster(res, key);
});

function sendPoster(res, key) {
  const colors = ['#bb6545', '#536a97', '#5b9279', '#983e5e', '#61755b', '#3f5d6f', '#765398'];
  const color = colors[Number(key) - 101];
  res.type('svg').send(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360" viewBox="0 0 240 360">
    <rect width="240" height="360" fill="#2b1925"/><circle cx="130" cy="105" r="74" fill="${color}"/>
    <path d="M0 266 112 129l54 82 74-45v194H0z" fill="${color}"/><path d="M0 287 153 197l87 113v50H0z" fill="#1e1626"/>
    <rect x="13" y="13" width="214" height="334" fill="none" stroke="#fff2ce" opacity=".65"/>
    <text x="120" y="323" text-anchor="middle" fill="#fff2ce" font-size="19" font-family="monospace">BEACON FILMS</text></svg>`);
}

app.get('/banner', (req, res) => res.send(`<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1"><title>Home banner preview</title>
  <link rel="stylesheet" href="/style.css"><script src="/shared.js" defer></script>
  <script src="/fixture-banner.js" defer></script>
  <main><section class="card span4 year-recap-home hidden" id="year-recap-home" aria-label="Annual viewing recap"></section></main></html>`));
app.get('/fixture-banner.js', (req, res) => res.type('js').send('loadYearRecapBanner();'));
app.get('/email', (req, res) => {
  const { html } = announcement({
    userId: 1, name: settings.name || 'Beacon Cinema', open: settings.open, close: settings.close,
    asOf, greeting: 'Example', posters: ['101', '102', '103'].map(key => ({ key, ...meta[key] })), base: '',
  });
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>Announcement email preview</title>
    <body style="margin:0;background:#0c0e12">${html}</body></html>`);
});
app.get('/', (req, res) => res.send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Annual recap fixture</title>
  <h1>Annual recap fixture</h1><ul><li><a href="/year-recap.html?motion=off">Full story</a></li>
  <li><a href="/year-recap.html?preview=4&amp;motion=off">Light story</a></li>
  <li><a href="/year-recap.html?preview=5">Zero plays</a></li>
  <li><a href="/year-recap.html?settings">Owner settings</a></li>
  <li><a href="/banner">Home banner</a></li><li><a href="/email">Announcement email</a></li></ul></html>`));
app.get('/year-recap.html', (req, res) => res.type('html').send(
  fs.readFileSync(path.join(root, 'year-recap.html'), 'utf8').replaceAll('{{ASSET_VERSION}}', 'fixture')));
app.use(express.static(root, { index: false }));
app.listen(port, '127.0.0.1', () => console.log(`Annual recap fixture: http://localhost:${port}/`));
