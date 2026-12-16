const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('parseSceneTitle splits title/year and reads every quality badge from a real release name, including BOTH the provider and the format tag', () => {
  const { parseSceneTitle } = require('../lib/sceneReleases');
  const p = parseSceneTitle('The Uprising 2026 2160p MA WEB-DL DDP5 1 Atmos DV H 265-UPDOWNING');
  assert.equal(p.cleanTitle, 'The Uprising');
  assert.equal(p.year, '2026');
  assert.equal(p.group, 'UPDOWNING');
  const byType = Object.fromEntries(p.badges.filter((b) => b.type !== 'src').map((b) => [b.type, b.text]));
  assert.equal(byType.res, '2160p');
  assert.equal(byType.audio, 'DDP5.1 Atmos');
  assert.equal(byType.hdr, 'DV');
  assert.equal(byType.video, 'H.265');
  const srcTexts = p.badges.filter((b) => b.type === 'src').map((b) => b.text);
  assert.deepEqual(srcTexts, ['MA', 'WEB-DL']);
});

test('parseSceneTitle does not read "NF" out of a release group name (real bug: "H 264-SYNFM" was mislabeled Netflix)', () => {
  const { parseSceneTitle } = require('../lib/sceneReleases');
  const p = parseSceneTitle('The Uprising 2026 720p MA WEB-DL DDP5 1 Atmos H 264-SYNFM');
  assert.equal(p.group, 'SYNFM');
  const srcTexts = p.badges.filter((b) => b.type === 'src').map((b) => b.text);
  assert.deepEqual(srcTexts, ['MA', 'WEB-DL']);
});

test('parseSceneTitle reads a bare "H264" codec tag with no separator (real bug: only "H 264"/"H.264" were recognized)', () => {
  const { parseSceneTitle } = require('../lib/sceneReleases');
  const p = parseSceneTitle('Coyote vs Acme 2026 AMZN WEB H264-MUSiCANA');
  const byType = Object.fromEntries(p.badges.map((b) => [b.type, b.text]));
  assert.equal(byType.video, 'H.264');
});

test('parseSceneTitle handles a plain HD release with no HDR/Atmos tags', () => {
  const { parseSceneTitle } = require('../lib/sceneReleases');
  const p = parseSceneTitle('The Swan Behind the Mirror 2026 1080p WEB H264-SuckMyNonFict');
  assert.equal(p.cleanTitle, 'The Swan Behind the Mirror');
  assert.equal(p.year, '2026');
  const byType = Object.fromEntries(p.badges.map((b) => [b.type, b.text]));
  assert.equal(byType.res, '1080p');
  assert.equal(byType.src, 'WEB');
  assert.equal(byType.hdr, undefined);
  assert.equal(byType.video, 'H.264');
});

test('parseSceneTitle recognizes "DD+" as the same tag as "DDP" (real gap: some real releases use DD+ instead)', () => {
  const { parseSceneTitle } = require('../lib/sceneReleases');
  const p = parseSceneTitle('Virginia Woolfs Night and Day 2026 720p AMZN WEB-DL DD+5 1 H 264-playWEB');
  const byType = Object.fromEntries(p.badges.map((b) => [b.type, b.text]));
  assert.equal(byType.audio, 'DD+5.1');
});

test('parseSceneTitle falls back to the whole string when no year is found', () => {
  const { parseSceneTitle } = require('../lib/sceneReleases');
  const p = parseSceneTitle('Untitled Project WEB-DL');
  assert.equal(p.cleanTitle, 'Untitled Project WEB-DL');
  assert.equal(p.year, null);
});

test('parseFeedXml extracts title/guid/pubDate/poster from a real feed item shape', () => {
  const { parseFeedXml } = require('../lib/sceneReleases');
  const xml = `<rss><channel>
    <item>
      <title>The Uprising 2026 MA WEB H264-MUSiCANA</title>
      <link>https://www.scnsrc.me/the-uprising-2026-ma-web-h264-musicana/</link>
      <pubDate>Tue, 29 Sep 2026 10:18:26 +0000</pubDate>
      <guid isPermaLink="false">https://www.scnsrc.me/?p=546973</guid>
      <description><![CDATA[<p><a href="..."><img src="https://images.scnsrc.me/images/2026/09/29/abc.jpg" alt="poster" height="240" /></a></p>]]></description>
    </item>
  </channel></rss>`;
  const items = parseFeedXml(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'The Uprising 2026 MA WEB H264-MUSiCANA');
  assert.equal(items[0].guid, 'https://www.scnsrc.me/?p=546973');
  assert.equal(items[0].poster, 'https://images.scnsrc.me/images/2026/09/29/abc.jpg');
});

test('parseFeedXml skips an item missing a poster rather than throwing', () => {
  const { parseFeedXml } = require('../lib/sceneReleases');
  const xml = `<item><title>No Poster 2026 WEB</title><pubDate>Tue, 29 Sep 2026 10:00:00 +0000</pubDate><guid>g1</guid><description><![CDATA[no image here]]></description></item>`;
  const items = parseFeedXml(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].poster, null);
});

test('isLowQualityRelease filters CAM and TELESYNC releases', () => {
  const { isLowQualityRelease } = require('../lib/sceneReleases');
  assert.equal(isLowQualityRelease('Tiny Fugitives 2026 720p CAM H264-CinemaCity'), true);
  assert.equal(isLowQualityRelease('The Uprising 2026 TELESYNC MULTi V3 x264-DKS'), true);
  assert.equal(isLowQualityRelease('The Uprising 2026 1080p AMZN WEB-DL DDP5 1 H 264-KyoGo'), false);
});

test('isLowQualityRelease does not false-positive on an unrelated word containing "cam"', () => {
  const { isLowQualityRelease } = require('../lib/sceneReleases');
  assert.equal(isLowQualityRelease('Camden Story 2026 1080p WEB-DL H264-GROUP'), false);
});

test('findTrackedMatch matches a scene release against Radarr\'s library by normalized title + year', () => {
  const { findTrackedMatch } = require('../lib/sceneReleases');
  const radarrMovies = [
    { title: "Virginia Woolf's Night and Day", originalTitle: null, year: 2026, tmdbId: 111 },
    { title: 'Colony', originalTitle: null, year: 2026, tmdbId: 222 },
  ];
  const match = findTrackedMatch('Virginia Woolfs Night and Day', '2026', radarrMovies);
  assert.ok(match);
  assert.equal(match.tmdbId, 111);
});

test('findTrackedMatch returns null when nothing matches', () => {
  const { findTrackedMatch } = require('../lib/sceneReleases');
  const match = findTrackedMatch('Some Brand New Movie', '2026', [{ title: 'Colony', year: 2026, tmdbId: 222 }]);
  assert.equal(match, null);
});

test('findTrackedMatch does not match the same title in a different year', () => {
  const { findTrackedMatch } = require('../lib/sceneReleases');
  const match = findTrackedMatch('Colony', '2019', [{ title: 'Colony', year: 2026, tmdbId: 222 }]);
  assert.equal(match, null);
});

function withTempDataDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-scene-releases-'));
  process.env.SCENE_RELEASES_DATA_DIR = dir;
  delete require.cache[require.resolve('../lib/sceneReleases')];
  const lib = require('../lib/sceneReleases');
  fn(lib);
  delete process.env.SCENE_RELEASES_DATA_DIR;
  delete require.cache[require.resolve('../lib/sceneReleases')];
}

test('mergeIngested dedupes by guid instead of accumulating duplicates on every poll', () => {
  withTempDataDir((lib) => {
    const item = { guid: 'a', raw: 'Movie A 2026 1080p WEB-DL', pubDate: new Date().toISOString() };
    lib.mergeIngested([item]);
    const merged = lib.mergeIngested([item]);
    assert.equal(merged.length, 1);
  });
});

test('mergeIngested drops items older than the retention window', () => {
  withTempDataDir((lib) => {
    const stale = { guid: 'old', raw: 'Old Movie 2020 1080p WEB-DL', pubDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString() };
    const fresh = { guid: 'new', raw: 'New Movie 2026 1080p WEB-DL', pubDate: new Date().toISOString() };
    const merged = lib.mergeIngested([stale, fresh]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].guid, 'new');
  });
});

test('mergeIngested sorts newest first', () => {
  withTempDataDir((lib) => {
    const older = { guid: 'older', raw: 'A 2026 1080p WEB-DL', pubDate: new Date(Date.now() - 60000).toISOString() };
    const newer = { guid: 'newer', raw: 'B 2026 1080p WEB-DL', pubDate: new Date().toISOString() };
    const merged = lib.mergeIngested([older, newer]);
    assert.deepEqual(merged.map((m) => m.guid), ['newer', 'older']);
  });
});

test('mergeIngested purges CAM/TELESYNC items already sitting in storage from before the filter existed, not just new ones', () => {
  withTempDataDir((lib) => {
    const camItem = { guid: 'cam1', raw: 'Tiny Fugitives 2026 720p CAM H264-CinemaCity', pubDate: new Date().toISOString() };
    lib.saveItems([camItem]);
    const merged = lib.mergeIngested([{ guid: 'new1', raw: 'Colony 2026 1080p WEB-DL', pubDate: new Date().toISOString() }]);
    assert.equal(merged.some((m) => m.guid === 'cam1'), false);
  });
});

// Real shape from GET /api/v3/qualityprofile against the owner's actual two
// profiles (2026-10-02) — "1080p Balanced" (id 7) allows SDTV through
// Bluray-1080p at 720p/1080p; "2160p Streaming" (id 8) allows ONLY
// WEBDL-2160p, not Bluray/UHD/Remux at 2160p.
const REAL_PROFILES_FIXTURE = [
  {
    id: 7, name: '1080p Balanced',
    items: [
      { quality: { resolution: 480, source: 'tv' }, allowed: true },
      { name: 'WEB 720p-1080p', allowed: true, items: [
        { quality: { resolution: 720, source: 'webdl' }, allowed: true },
        { quality: { resolution: 1080, source: 'webdl' }, allowed: true },
      ] },
      { quality: { resolution: 720, source: 'tv' }, allowed: true },
      { quality: { resolution: 1080, source: 'tv' }, allowed: true },
      { quality: { resolution: 720, source: 'webrip' }, allowed: true },
      { quality: { resolution: 720, source: 'bluray' }, allowed: true },
      { quality: { resolution: 1080, source: 'bluray' }, allowed: true },
      { quality: { resolution: 2160, source: 'bluray' }, allowed: false },
    ],
  },
  {
    id: 8, name: '2160p Streaming',
    items: [
      { quality: { resolution: 2160, source: 'webdl' }, allowed: true },
      { quality: { resolution: 2160, source: 'bluray' }, allowed: false },
    ],
  },
];

test('buildAllowedQualitySet collects every allowed resolution+source across all profiles, from both plain and grouped items', () => {
  const { buildAllowedQualitySet } = require('../lib/sceneReleases');
  const set = buildAllowedQualitySet(REAL_PROFILES_FIXTURE);
  assert.equal(set.has('1080-bluray'), true);
  assert.equal(set.has('720-webdl'), true); // from inside the nested group
  assert.equal(set.has('2160-webdl'), true);
  assert.equal(set.has('2160-bluray'), false); // explicitly not allowed by either profile
});

test('matchesAllowedQuality rejects 2160p BluRay/UHD even though 2160p itself is allowed under a different source (the real bug this feature fixes)', () => {
  const { buildAllowedQualitySet, matchesAllowedQuality } = require('../lib/sceneReleases');
  const set = buildAllowedQualitySet(REAL_PROFILES_FIXTURE);
  assert.equal(matchesAllowedQuality('2160p', 'BluRay', set), false);
  assert.equal(matchesAllowedQuality('2160p', 'WEB-DL', set), true);
});

test('matchesAllowedQuality accepts 1080p and 720p BluRay (both allowed under "1080p Balanced")', () => {
  const { buildAllowedQualitySet, matchesAllowedQuality } = require('../lib/sceneReleases');
  const set = buildAllowedQualitySet(REAL_PROFILES_FIXTURE);
  assert.equal(matchesAllowedQuality('1080p', 'BluRay', set), true);
  assert.equal(matchesAllowedQuality('720p', 'BluRay', set), true);
});

test('matchesAllowedQuality falls back to resolution-only matching when the format tag was not recognized, rather than hiding the release', () => {
  const { buildAllowedQualitySet, matchesAllowedQuality } = require('../lib/sceneReleases');
  const set = buildAllowedQualitySet(REAL_PROFILES_FIXTURE);
  assert.equal(matchesAllowedQuality('1080p', null, set), true); // 1080p is allowed under some source
});

test('matchesAllowedQuality returns true unconditionally when no profile set is supplied (filter disabled, e.g. a Radarr outage)', () => {
  const { matchesAllowedQuality } = require('../lib/sceneReleases');
  assert.equal(matchesAllowedQuality('2160p', 'BluRay', null), true);
});

test('matchesAllowedQuality rejects an item with no detected resolution once a real filter is active', () => {
  const { buildAllowedQualitySet, matchesAllowedQuality } = require('../lib/sceneReleases');
  const set = buildAllowedQualitySet(REAL_PROFILES_FIXTURE);
  assert.equal(matchesAllowedQuality(null, 'BluRay', set), false);
});

test('dedupeByTitle keeps only the highest-resolution release of the real "Nirvanna" case (four posted variants, one kept)', () => {
  const { dedupeByTitle } = require('../lib/sceneReleases');
  const items = [
    { guid: '1', cleanTitle: 'Nirvanna The Band The Show The Movie', year: '2025', res: '1080p', format: 'BluRay', pubDate: '2026-09-29T00:00:00Z' },
    { guid: '2', cleanTitle: 'Nirvanna the Band the Show the Movie', year: '2025', res: '1080p', format: 'BluRay', pubDate: '2026-09-29T01:00:00Z' },
    { guid: '3', cleanTitle: 'Nirvanna the Band the Show the Movie', year: '2025', res: '720p', format: 'BluRay', pubDate: '2026-09-29T02:00:00Z' },
  ];
  const result = dedupeByTitle(items);
  assert.equal(result.length, 1);
  assert.equal(result[0].guid, '2'); // same 1080p score as guid 1, but posted later
});

test('dedupeByTitle treats a case/spacing difference in cleanTitle as the same movie (normalizeTitle-based key)', () => {
  const { dedupeByTitle } = require('../lib/sceneReleases');
  const items = [
    { guid: '1', cleanTitle: "Virginia Woolf's Night and Day", year: '2026', res: '1080p', format: 'WEB-DL', pubDate: '2026-09-29T00:00:00Z' },
    { guid: '2', cleanTitle: 'Virginia Woolfs Night and Day', year: '2026', res: '1080p', format: 'WEB-DL', pubDate: '2026-09-29T01:00:00Z' },
  ];
  assert.equal(dedupeByTitle(items).length, 1);
});

test('dedupeByTitle never collapses two different movies that happen to share a year', () => {
  const { dedupeByTitle } = require('../lib/sceneReleases');
  const items = [
    { guid: '1', cleanTitle: 'Movie One', year: '2026', res: '1080p', format: 'BluRay', pubDate: new Date().toISOString() },
    { guid: '2', cleanTitle: 'Movie Two', year: '2026', res: '1080p', format: 'BluRay', pubDate: new Date().toISOString() },
  ];
  assert.equal(dedupeByTitle(items).length, 2);
});

test('dedupeByTitle falls back to guid (never collapses) for items with no resolved cleanTitle, matching mergeIngested\'s own pre-parseSceneTitle test fixtures', () => {
  const { dedupeByTitle } = require('../lib/sceneReleases');
  const items = [
    { guid: 'a', pubDate: new Date().toISOString() },
    { guid: 'b', pubDate: new Date().toISOString() },
  ];
  assert.equal(dedupeByTitle(items).length, 2);
});

test('mergeIngested end to end: the real screenshot scenario -- two 2160p BluRay releases dropped entirely, three 1080p/720p BluRay releases of the same movie collapsed to one', () => {
  withTempDataDir((lib) => {
    const allowed = lib.buildAllowedQualitySet(REAL_PROFILES_FIXTURE);
    const now = new Date().toISOString();
    const incoming = [
      { guid: '1', raw: 'Nirvanna The Band The Show The Movie 2025 2160p UHD BluRay X265-SNOW', cleanTitle: 'Nirvanna The Band The Show The Movie', year: '2025', res: '2160p', format: 'BluRay', pubDate: now },
      { guid: '2', raw: 'Nirvanna The Band The Show The Movie 2025 2160p UHD BluRay H265-COCAIN', cleanTitle: 'Nirvanna The Band The Show The Movie', year: '2025', res: '2160p', format: 'BluRay', pubDate: now },
      { guid: '3', raw: 'Nirvanna the Band the Show the Movie 2025 1080p BluRay H264-PRiSTiNE', cleanTitle: 'Nirvanna the Band the Show the Movie', year: '2025', res: '1080p', format: 'BluRay', pubDate: now },
      { guid: '4', raw: 'Nirvanna the Band the Show the Movie 2025 1080p BluRay x264-SEGMENT', cleanTitle: 'Nirvanna the Band the Show the Movie', year: '2025', res: '1080p', format: 'BluRay', pubDate: now },
      { guid: '5', raw: 'Nirvanna the Band the Show the Movie 2025 720p BluRay x264-SEGMENT', cleanTitle: 'Nirvanna the Band the Show the Movie', year: '2025', res: '720p', format: 'BluRay', pubDate: now },
    ];
    const merged = lib.mergeIngested(incoming, allowed);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].res, '1080p'); // best remaining after the 2160p BluRay pair is excluded
  });
});

test('annotateAndFilterOwned drops movies Radarr already has a file for, keeps tracked-but-missing and unknown ones', () => {
  const { annotateAndFilterOwned } = require('../lib/sceneReleases');
  const radarr = [
    { title: 'Have It', year: 2026, tmdbId: 1, hasFile: true },
    { title: 'Wanted Only', year: 2026, tmdbId: 2, hasFile: false },
  ];
  const items = [
    { cleanTitle: 'Have It', year: '2026' },
    { cleanTitle: 'Wanted Only', year: '2026' },
    { cleanTitle: 'Not In Radarr', year: '2026' },
  ];
  const out = annotateAndFilterOwned(items, radarr);
  assert.deepEqual(out.map((i) => i.cleanTitle), ['Wanted Only', 'Not In Radarr']);
  assert.equal(out[0].tracked, true);
  assert.equal(out[0].tmdbId, 2);
  assert.equal(out[1].tracked, false);
  assert.equal(out[1].tmdbId, null);
});

test('pickLookupPoster takes the TMDB poster of a movie whose title matches and whose year is within one, and ignores look-alikes', () => {
  const { pickLookupPoster } = require('../lib/sceneReleases');
  const img = (u) => [{ coverType: 'fanart', remoteUrl: 'f' }, { coverType: 'poster', remoteUrl: u }];
  const results = [
    { title: 'Bouma Returns', year: 2026, images: img('https://image.tmdb.org/wrong.jpg') },
    { title: 'Bouma', year: 2019, images: img('https://image.tmdb.org/old.jpg') },
    { title: 'Bouma', year: 2026, images: img('https://image.tmdb.org/right.jpg') },
  ];
  assert.equal(pickLookupPoster(results, 'Bouma', '2026'), 'https://image.tmdb.org/right.jpg');
  assert.equal(pickLookupPoster(results, 'Nothing Here', '2026'), null);
  assert.equal(pickLookupPoster([{ title: 'Bouma', year: 2026, images: [] }], 'Bouma', '2026'), null);
  assert.equal(pickLookupPoster(null, 'Bouma', '2026'), null);
});

test('fillMissingPosters looks up only releases with no poster, reuses a stored one, caps lookups, and remembers a miss for a day', async () => {
  const { fillMissingPosters } = require('../lib/sceneReleases');
  const calls = [];
  const lookup = async (term) => {
    calls.push(term);
    if (term.startsWith('Digger')) return [{ title: 'Digger', year: 2026, images: [{ coverType: 'poster', remoteUrl: 'https://image.tmdb.org/d.jpg' }] }];
    return [];
  };
  const now = Date.UTC(2026, 11, 16);
  const items = [
    { guid: 'a', cleanTitle: 'Has Feed Image', year: '2026', poster: 'https://feed/a.jpg' },
    { guid: 'b', cleanTitle: 'Digger', year: '2026', poster: null },
    { guid: 'c', cleanTitle: 'Stored Already', year: '2026', poster: null },
    { guid: 'd', cleanTitle: 'Missed Recently', year: '2026', poster: null },
    { guid: 'e', cleanTitle: 'Missed Long Ago', year: '2026', poster: null },
    { guid: 'f', cleanTitle: 'Over The Cap', year: '2026', poster: null },
  ];
  const existing = [
    { guid: 'c', poster: 'https://image.tmdb.org/stored.jpg' },
    { guid: 'd', posterTried: now - 3600e3 },
    { guid: 'e', posterTried: now - 48 * 3600e3 },
  ];
  await fillMissingPosters(items, existing, lookup, now, 2);
  assert.deepEqual(calls, ['Digger 2026', 'Missed Long Ago 2026']);   // cap of 2; a, c, d never looked up
  assert.equal(items[0].poster, 'https://feed/a.jpg');
  assert.equal(items[1].poster, 'https://image.tmdb.org/d.jpg');
  assert.equal(items[2].poster, 'https://image.tmdb.org/stored.jpg');
  assert.equal(items[3].posterTried, now - 3600e3);
  assert.equal(items[4].posterTried, now);                            // a miss is remembered
  assert.equal(items[4].poster, null);
  assert.equal(items[5].posterTried, undefined);                      // over the cap: untouched, tried next check
});

test('fillMissingPosters survives a failing lookup and marks the release as tried', async () => {
  const { fillMissingPosters } = require('../lib/sceneReleases');
  const items = [{ guid: 'x', cleanTitle: 'Boom', year: '2026', poster: null }];
  await fillMissingPosters(items, [], async () => { throw new Error('radarr down'); }, 1000, 5);
  assert.equal(items[0].poster, null);
  assert.equal(items[0].posterTried, 1000);
});

test('fillMissingPosters also fills a stored release that has left the feed when given the stored list as its own history', async () => {
  const { fillMissingPosters } = require('../lib/sceneReleases');
  const stored = [
    { guid: 'old', cleanTitle: 'Digger', year: '2026', poster: null },
    { guid: 'tried', cleanTitle: 'Nope', year: '2026', poster: null, posterTried: 1_000 },
  ];
  const calls = [];
  const lookup = async (term) => { calls.push(term); return [{ title: 'Digger', year: 2026, images: [{ coverType: 'poster', remoteUrl: 'https://image.tmdb.org/d.jpg' }] }]; };
  await fillMissingPosters(stored, stored, lookup, 2_000, 5);
  assert.deepEqual(calls, ['Digger 2026']);                // the recently tried one is skipped
  assert.equal(stored[0].poster, 'https://image.tmdb.org/d.jpg');
  assert.equal(stored[1].poster, null);
});
