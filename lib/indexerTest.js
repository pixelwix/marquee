// Runs an indexer's built-in test in Prowlarr, then in Sonarr and Radarr for the
// synced "<name> (Prowlarr)" entries. Each app keeps its own failure flag for an
// indexer, and the flag can stay "unavailable" for hours after a site recovers
// until someone runs the test. The test POST changes nothing but the app's own flag.
const axios = require('axios');

const APPS = [
  { app: 'prowlarr', urlEnv: 'PROWLARR_URL', keyEnv: 'PROWLARR_API_KEY', api: 'v1' },
  { app: 'sonarr', urlEnv: 'SONARR_URL', keyEnv: 'SONARR_API_KEY', api: 'v3' },
  { app: 'radarr', urlEnv: 'RADARR_URL', keyEnv: 'RADARR_API_KEY', api: 'v3' },
];

/** Remove API key values (and anything that looks like a URL) from a message. */
function scrub(text) {
  return String(text == null ? '' : text)
    .replace(/(apikey|api_key|token|passkey)=[^&\s"')]*/gi, '$1=***')
    .replace(/https?:\/\/[^\s"')]+/gi, '[url]')
    .slice(0, 300);
}

function errorText(err) {
  const d = err?.response?.data;
  let msg = '';
  if (Array.isArray(d)) msg = d.map(e => e?.errorMessage || e?.message || '').filter(Boolean).join('; ');
  else if (d && typeof d === 'object') msg = d.errorMessage || d.message || '';
  else if (typeof d === 'string') msg = d;
  if (!msg) msg = err?.message || 'Test failed';
  if (err?.response?.status === 429 && !/429/.test(msg)) msg = `HTTP 429 ${msg}`;
  return msg;
}

/** Turn a raw failure message into the owner-facing text. Never returns keys or URLs. */
function classifyFailure(raw) {
  const text = String(raw || '');
  if (/credentials appears to be invalid/i.test(text)) return 'Login or cookie expired — update it in Prowlarr';
  if (/\b429\b|too many requests/i.test(text)) return 'Rate limited by Prowlarr (it has this indexer disabled)';
  return scrub(text) || 'Test failed';
}

async function runOne(cfg, indexer, http) {
  try {
    await http.post(`${process.env[cfg.urlEnv]}/api/${cfg.api}/indexer/test`, indexer, {
      headers: { 'X-Api-Key': process.env[cfg.keyEnv] }, timeout: 60000,
    });
    return { app: cfg.app, ok: true, message: 'OK' };
  } catch (err) {
    return { app: cfg.app, ok: false, message: classifyFailure(errorText(err)) };
  }
}

async function listIndexers(cfg, http) {
  const { data } = await http.get(`${process.env[cfg.urlEnv]}/api/${cfg.api}/indexer`, {
    headers: { 'X-Api-Key': process.env[cfg.keyEnv] }, timeout: 20000,
  });
  return Array.isArray(data) ? data : [];
}

/**
 * Returns { name, results: [{app, ok, message}] }, or null when Prowlarr has no
 * indexer with that id. Apps that are not configured are skipped; an app with no
 * matching "<name> (Prowlarr)" entry reports ok:false "Not synced".
 */
async function testIndexer(id, http = axios) {
  const prowlarr = APPS[0];
  const all = await listIndexers(prowlarr, http);
  const indexer = all.find(i => i.id === id);
  if (!indexer) return null;
  const results = [await runOne(prowlarr, indexer, http)];
  for (const cfg of APPS.slice(1)) {
    if (!process.env[cfg.urlEnv] || !process.env[cfg.keyEnv]) continue;
    try {
      const mine = (await listIndexers(cfg, http)).find(i => i.name === `${indexer.name} (Prowlarr)`);
      if (!mine) { results.push({ app: cfg.app, ok: false, message: 'Not synced to this app' }); continue; }
      results.push(await runOne(cfg, mine, http));
    } catch (err) {
      results.push({ app: cfg.app, ok: false, message: 'Could not reach app' });
    }
  }
  return { name: indexer.name, results };
}

module.exports = { testIndexer, classifyFailure, scrub, errorText };
