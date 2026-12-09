const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../public/admin-people.js');
const { computeStatus } = require('../lib/notice');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
const NOW = Date.UTC(2026, 11, 9, 18, 0, 0);
const HOUR = 3600000, DAY = 24 * HOUR;

test('recencyOf buckets the last sign-in into day / week / older', () => {
  assert.equal(P.recencyOf(NOW - 5 * 60000, NOW), 'day');
  assert.equal(P.recencyOf(NOW - 23 * HOUR, NOW), 'day');
  assert.equal(P.recencyOf(NOW - 2 * DAY, NOW), 'week');
  assert.equal(P.recencyOf(NOW - 7 * DAY, NOW), 'older');
  assert.equal(P.recencyOf(String(NOW - HOUR), NOW), 'day', 'data-* attributes arrive as strings');
  for (const bad of ['', null, undefined, 'abc', 0, -5]) assert.equal(P.recencyOf(bad, NOW), '');
});

test('signinCounts counts people, with week including day', () => {
  const c = P.signinCounts([NOW - HOUR, NOW - 3 * DAY, NOW - 30 * DAY, ''], NOW);
  assert.deepEqual(c, { total: 4, day: 1, week: 2 });
  assert.deepEqual(P.signinCounts([], NOW), { total: 0, day: 0, week: 0 });
  assert.deepEqual(P.signinCounts(undefined, NOW), { total: 0, day: 0, week: 0 });
});

test('peopleSummary builds the head line from whatever has loaded', () => {
  assert.equal(P.peopleSummary({}), null);
  assert.equal(P.peopleSummary({ signins: { total: 6, day: 1, week: 5 } }), '5 people signed in this week');
  assert.equal(P.peopleSummary({ signins: { total: 6, day: 1, week: 1 } }), '1 person signed in this week');
  assert.equal(P.peopleSummary({ signins: { total: 3, day: 0, week: 0 } }), 'Nobody signed in this week');
  assert.equal(P.peopleSummary({ shares: { total: 14, pending: 2 } }), '12 with access · 2 invites pending');
  assert.equal(P.peopleSummary({ shares: { total: 1, pending: 1 } }), '1 invite pending');
  assert.equal(
    P.peopleSummary({ signins: { total: 9, day: 2, week: 4 }, shares: { total: 10, pending: 0 } }),
    '4 people signed in this week · 10 with access'
  );
});

test('noticeStatus follows lib/notice.js computeStatus exactly', () => {
  const times = [null, NOW - DAY, NOW + DAY];
  for (const startsAt of times) {
    for (const endsAt of times) {
      const notice = { message: 'x', startsAt, endsAt };
      assert.equal(P.noticeStatus({ hasNotice: true, startsAt, endsAt }, NOW), computeStatus(notice, NOW), JSON.stringify({ startsAt, endsAt }));
    }
  }
  assert.equal(P.noticeStatus({ hasNotice: false }, NOW), computeStatus(null, NOW));
});

test('parseLocalDateTime reads datetime-local values the way admin.js posts them', () => {
  assert.equal(P.parseLocalDateTime(''), null);
  assert.equal(P.parseLocalDateTime(undefined), null);
  assert.equal(P.parseLocalDateTime('not a date'), null);
  assert.equal(P.parseLocalDateTime('2026-12-09T18:30'), new Date('2026-12-09T18:30').getTime());
});

test('noticeHeadline says when the notice shows', () => {
  const fmt = t => `T${t}`;
  assert.equal(P.noticeHeadline('active', {}, fmt), 'Live on the family dashboard until you clear it');
  assert.equal(P.noticeHeadline('active', { endsAt: 5 }, fmt), 'Live on the family dashboard until T5');
  assert.equal(P.noticeHeadline('scheduled', { startsAt: 3 }, fmt), 'Scheduled to go live T3');
  assert.equal(P.noticeHeadline('scheduled', { startsAt: 3, endsAt: 9 }, fmt), 'Scheduled to go live T3, until T9');
  assert.equal(P.noticeHeadline('expired', { endsAt: 2 }, fmt), 'Expired T2, no longer showing');
  assert.equal(P.noticeHeadline('none', {}, fmt), null);
  assert.deepEqual(Object.keys(P.NOTICE_CHIPS).sort(), ['active', 'expired', 'scheduled']);
});

test('periodFromLabel reads the month admin.js writes into the recap heading', () => {
  assert.equal(P.periodFromLabel('Monthly Recap — November 2026'), 'November 2026');
  assert.equal(P.periodFromLabel('Monthly Recap'), null);
  assert.equal(P.periodFromLabel(''), null);
  assert.equal(P.periodFromLabel(null), null);
  // Guard the coupling: admin.js must still write "Monthly Recap — <label>".
  assert.match(read('admin.js'), /label\.textContent = `Monthly Recap — \$\{period\.label\}`/);
});

test('newsletterSummary counts who qualifies and who already got it', () => {
  assert.equal(P.newsletterSummary({}), null);
  assert.equal(P.newsletterSummary({ period: 'November 2026' }), 'November 2026 recap');
  assert.equal(P.newsletterSummary({ period: 'November 2026', total: 0 }), 'November 2026 recap · nobody qualifies yet');
  assert.equal(P.newsletterSummary({ period: 'November 2026', total: 1 }), 'November 2026 recap · 1 person qualifies · none sent yet');
  assert.equal(
    P.newsletterSummary({ period: 'November 2026', total: 9, sent: 3, blocked: 1 }),
    "November 2026 recap · 9 people qualify · 3 already sent · 1 can't receive it"
  );
});

test('historyStateOf maps the dot admin.js draws to a send status', () => {
  assert.equal(P.historyStateOf('state-dot '), 'sent');
  assert.equal(P.historyStateOf('state-dot paused'), 'sending');
  assert.equal(P.historyStateOf('state-dot danger'), 'failed');
  assert.equal(P.historyStateOf(undefined), 'sent');
  assert.deepEqual(Object.keys(P.HISTORY_CHIPS).sort(), ['failed', 'sending', 'sent']);
  // Guard the coupling: loadNewsletterHistory still picks the dot from row.status this way.
  assert.match(read('admin.js'), /state-dot \$\{row\.status === 'sent' \? '' : row\.status === 'sending' \? 'paused' : 'danger'\}/);
});

test('PRIVACY_PRESETS match the preset buttons in admin.js', () => {
  const src = read('admin.js');
  const re = /getElementById\('privacy-preset-(\w+)'\)\.addEventListener\('click', \(\) => applyPrivacyPreset\((\{[\s\S]*?\})\)\);/g;
  const found = {};
  for (const m of src.matchAll(re)) found[m[1]] = vm.runInNewContext(`(${m[2]})`);
  assert.deepEqual(Object.keys(found).sort(), ['family', 'open', 'strict']);
  for (const name of Object.keys(found)) assert.deepEqual({ ...P.PRIVACY_PRESETS[name] }, { ...found[name] }, name);
});

test('matchPreset finds an exact preset and ignores the origins toggle', () => {
  assert.equal(P.matchPreset({ ...P.PRIVACY_PRESETS.family, originsEnabled: 'false' }), 'family');
  assert.equal(P.matchPreset({ ...P.PRIVACY_PRESETS.strict, originsEnabled: 'true' }), 'strict');
  assert.equal(P.matchPreset({ ...P.PRIVACY_PRESETS.open, statsLeaderboard: 'anonymous_leaderboard' }), null);
  assert.equal(P.matchPreset(null), null);
});

test('dirtyKeys lists changed fields, and nothing before a baseline exists', () => {
  const saved = { streamUserIdentity: 'full', originsEnabled: 'true' };
  assert.deepEqual(P.dirtyKeys(saved, { ...saved }), []);
  assert.deepEqual(P.dirtyKeys(saved, { ...saved, originsEnabled: 'false' }), ['originsEnabled']);
  assert.deepEqual(P.dirtyKeys(null, saved), []);
});

test('privacySummary names the preset and the saved state', () => {
  assert.equal(P.privacySummary({ preset: 'family' }), 'Family preset');
  assert.equal(P.privacySummary({ preset: null, dirty: 0 }), 'Custom settings · all changes saved');
  assert.equal(P.privacySummary({ preset: 'open', dirty: 2 }), 'Full Open preset · 2 unsaved changes');
  assert.equal(P.privacySummary({ preset: 'strict', dirty: 1 }), 'Strict preset · 1 unsaved change');
});

test('admin-people.css braces are balanced', () => {
  const css = read('admin-people.css').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.equal(depth, 0, 'unclosed block in admin-people.css');
});

test('admin.html keeps every hook the people pages rely on, once each', () => {
  const html = read('admin.html');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(dupes, [], 'duplicate ids in admin.html');
  const needed = [
    // panes and bodies admin.js renders into or binds to
    'settings-signins-tab', 'admin-logins-body', 'settings-invite-tab', 'invite-test-email-btn', 'invite-test-email-status',
    'invite-email-input', 'invite-libraries-body', 'invite-send-btn', 'invite-send-status', 'invite-shares-body',
    'settings-notice-tab', 'notice-status-text', 'notice-message-input', 'notice-starts-input', 'notice-ends-input',
    'notice-clear-btn', 'notice-save-btn', 'notice-save-status',
    'settings-newsletter-tab', 'newsletter-test-email-btn', 'newsletter-test-email-to', 'newsletter-test-email-status',
    'newsletter-period-label', 'newsletter-select-all-btn', 'newsletter-allow-resend', 'newsletter-candidates-body',
    'newsletter-send-btn', 'newsletter-send-status', 'newsletter-history-body',
    'settings-privacy-tab', 'privacy-preset-strict', 'privacy-preset-family', 'privacy-preset-open', 'privacy-origins-input',
    'privacy-identity-input', 'privacy-media-input', 'privacy-technical-input', 'privacy-stats-input',
    'privacy-save-btn', 'privacy-save-status',
    // added for these pages
    'people-head', 'people-head-sub', 'people-invite-jump', 'invite-shares-count',
    'notice-head', 'notice-head-sub', 'notice-current', 'notice-current-msg', 'notice-current-chip', 'notice-message-count',
    'newsletter-head', 'newsletter-head-sub', 'privacy-head', 'privacy-head-sub', 'privacy-save-state', 'privacy-dirty-note'
  ];
  for (const id of needed) assert.ok(ids.includes(id), `missing #${id}`);
  for (const sec of ['people', 'notice', 'newsletter', 'privacy']) {
    assert.match(html, new RegExp(`<section class="page-head" id="${sec}-head" data-section="${sec}">`), `${sec} page head`);
  }
  for (const preset of ['hardware', 'network', 'software', 'touchGrass', 'watchedEverything', 'skynetWisdom']) {
    assert.ok(html.includes(`data-preset="${preset}"`), `notice preset ${preset}`);
  }
  // The safety wording on the Newsletter page stays word for word.
  assert.ok(html.includes('Nothing sends automatically — pick who gets it below.'));
});
