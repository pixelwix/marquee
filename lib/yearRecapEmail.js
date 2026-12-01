const sharp = require('sharp');
const crypto = require('node:crypto');
const { buildUnsubscribeUrl } = require('./recapUnsubscribe');

function escape(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function posterPath(value) {
  return typeof value === 'string' && /^\/library\/metadata\/\d+\/thumb(?:\/\d+)?$/.test(value);
}

function artSignature(key, { title = '', thumb = '', backup = '' } = {}) {
  const payload = title || thumb || backup ? JSON.stringify([key, title, thumb, backup]) : key;
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update('year-recap-poster:' + payload).digest('base64url');
}

function verifyArt(key, signature, { title = '', thumb = '', backup = '' } = {}) {
  if (!/^\d+$/.test(key) || typeof signature !== 'string' || typeof title !== 'string' || title.length > 160 ||
      (thumb !== '' && !posterPath(thumb)) || (backup !== '' && !posterPath(backup))) return false;
  const expected = Buffer.from(artSignature(key, { title, thumb, backup }));
  const supplied = Buffer.from(signature);
  return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
}

async function posterPlaceholder(title) {
  const text = (title || 'Plex poster').replace(/[\x00-\x1f\ufffe\uffff]/g, ' ').trim();
  const lines = text.match(/.{1,14}(?:\s|$)|.{1,14}/gu) || ['Plex poster'];
  const display = lines.slice(0, 6);
  if (lines.length > display.length) display[5] = display[5].trimEnd() + '…';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360">
    <rect width="240" height="360" fill="#321e36"/>
    <path d="M0 105 240 0v145L0 250z" fill="#653d53"/>
    <rect x="12" y="12" width="216" height="336" rx="6" fill="none" stroke="#c9895d"/>
    <path d="m109 65 26 15-26 15z" fill="#ffad58"/>
    <g text-anchor="middle" fill="#fff3e5" font-family="sans-serif" font-size="17" font-weight="bold">
      ${display.map((line, index) => `<text x="120" y="${192 + index * 23}">${escape(line.trim())}</text>`).join('')}
    </g></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

function announcement({ userId, name, open, close, asOf, greeting, posters = [], test = false,
  base = process.env.PUBLIC_URL || 'http://localhost:4000' }) {
  base = base.replace(/\/+$/, '');
  const title = 'Your Year on ' + name;
  const art = posters.slice(0, 3).map(item => {
    const key = /^\d+$/.test(item.ratingKey || item.key) ? String(item.ratingKey || item.key) : '0';
    const title = String(item.title || '').slice(0, 160).toWellFormed();
    const thumb = posterPath(item.thumb) ? item.thumb : '';
    const backup = posterPath(item.historyThumb) && item.historyThumb !== thumb ? item.historyThumb : '';
    const query = new URLSearchParams({ s: artSignature(key, { title, thumb, backup }), t: title, p: thumb, b: backup });
    return `<td align="center" style="padding:5px;width:33%"><img src="${escape(base + '/api/year-recap/art/' + key + '.jpg?' + query)}" width="120" alt="${escape(title || 'Plex poster')}" style="display:block;width:100%;max-width:120px;height:auto;border:0;background:#321e36;color:#fff3e5"></td>`;
  }).join('');
  const date = (day, year) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year, timeZone: 'UTC',
  });
  const opens = date(open);
  const closes = date(close);
  const cutoff = asOf ? date(asOf, 'numeric') : null;
  const unsubscribe = escape(buildUnsubscribeUrl(userId, base));
  return {
    subject: (test ? '[Test] ' : '') + title.replace(/[\r\n]/g, ' ') + ' is ready',
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0c0e12;color:#edeff3;font:15px Arial,sans-serif"><tr><td align="center" style="padding:24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;text-align:left;background:#12151a;border:1px solid #2a2f3a;border-radius:14px">
<tr><td style="padding:22px;border-bottom:1px solid #2a2f3a"><p style="color:#f0b429;font:bold 12px monospace;letter-spacing:2px;text-transform:uppercase">${escape(name)}</p>
${art ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#321e2b"><tr>${art}</tr></table>` : ''}
<h1 style="font:bold 34px/1 Arial,sans-serif;color:#edeff3">${escape(title)}</h1>
<p style="color:#a8afbf;line-height:1.55">${greeting ? `Hi ${escape(greeting)}, see` : 'See'} what you watched most and how the server spent the year.</p></td></tr>
<tr><td style="padding:20px 22px"><a href="${escape(base + '/year-recap.html')}" style="display:inline-block;border-radius:8px;background:#f0b429;color:#12151a;font-weight:bold;padding:12px 14px;text-decoration:none">Watch your recap →</a>
<p style="color:#a8afbf;font-size:13px;line-height:1.5">Available ${opens} through ${closes}.${cutoff ? `<br>As of ${cutoff} · Updates through ${closes}` : ''}</p>
<a href="${unsubscribe}" style="color:#a8afbf;font-size:12px">Unsubscribe from recap email</a></td></tr></table></td></tr></table>`,
  };
}

async function sendAnnouncement({ users, periodKey, actor, log, isUnsubscribed, deliver, active,
  pause = () => new Promise(resolve => setTimeout(resolve, 2000)) }) {
  for (const user of users) {
    if (!(await active())) break;
    if (await isUnsubscribed(user.user_id)) continue;
    const claim = await log.claim({
      periodKey, userId: user.user_id, requestedBy: actor, noRetry: true,
    });
    if (!claim.claimed) continue;
    try {
      await deliver(user);
    } catch {
      await log.finish(claim.attemptId, { ok: false, error: 'Announcement delivery failed' });
      await pause();
      continue;
    }
    await log.finish(claim.attemptId, { ok: true });
    await pause();
  }
}

module.exports = { announcement, verifyArt, sendAnnouncement, posterPath, posterPlaceholder };
