const { extractTmdbId } = require('./guid');

const DEFAULT_SETTINGS = { enabled: false, open: '2026-12-15', close: '2027-01-15', name: '' };
const DAY = 86400000;
const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const windows = [
  ['Midnight–3 am', 'Night owl'], ['3–6 am', 'Night owl'], ['6–9 am', 'Early bird'],
  ['9 am–noon', 'Morning viewer'], ['Noon–3 pm', 'Matinee regular'], ['3–6 pm', 'Matinee regular'],
  ['6–9 pm', 'Prime-time regular'], ['9 pm–midnight', 'Night owl'],
];

function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function parseSettings(input) {
  const validDay = day => typeof day === 'string' && /^20\d\d-\d\d-\d\d$/.test(day) &&
    Date.parse(day) && new Date(day).toISOString().slice(0, 10) === day;
  if (typeof input?.enabled !== 'boolean' || !validDay(input.open) || !validDay(input.close) ||
      input.close < input.open || typeof input.name !== 'string' || input.name.length > 80 ||
      /[\x00-\x1f\x7f]/.test(input.name)) throw new Error('Enter valid dates and a server name of up to 80 characters.');
  return { enabled: input.enabled, open: input.open, close: input.close, name: input.name.trim() };
}

function isOpen(settings, now) {
  const day = localDay(now);
  return settings.enabled && day >= settings.open && day <= settings.close;
}

function edition(settings, now) {
  const year = Number(settings.open.slice(0, 4));
  return {
    year,
    start: +new Date(year, 0, 1),
    end: Math.min(+now, +new Date(year + 1, 0, 1), +closeExclusive(settings.close)),
  };
}

function closeExclusive(day) {
  const next = new Date(day + 'T00:00:00');
  next.setDate(next.getDate() + 1);
  return next;
}

function friendlyName(raw) {
  return String(raw || '').trim().replace(/\s+v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/i, '').trim();
}

function titleKey(row) {
  const value = String((row.media_type === 'episode' ? row.grandparent_rating_key : row.rating_key) || '');
  return /^[1-9]\d*$/.test(value) ? value : '';
}

function historyRowId(row) {
  return String([row?.row_id, row?.id].find(id => /^[1-9]\d*$/.test(String(id))) || '');
}

function increment(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

function counts(map) {
  return [...map].sort(([a, ac], [b, bc]) => bc - ac || (a < b ? -1 : a > b ? 1 : 0));
}

function records(days) {
  const [day, plays] = counts(days)[0];
  let streak = null;
  let run = null;
  for (const current of [...days.keys()].sort()) {
    if (run && Date.parse(current) - Date.parse(run.end) === DAY) {
      run.end = current;
      run.days++;
    } else {
      run = { start: current, end: current, days: 1 };
    }
    if (!streak || run.days > streak.days) streak = { ...run };
  }
  return { day, plays, streak };
}

function normalizedTitle(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function yearOf(value) {
  return /^\d{4}(?:$|-)/.test(String(value)) ? String(value).slice(0, 4) : '';
}

function historyTitle(row, meta) {
  const movie = row.media_type === 'movie';
  const title = (movie ? row.title : row.grandparent_title) || meta?.title || '';
  const year = yearOf((movie ? row.year : row.grandparent_year) || meta?.year);
  const ratingKey = titleKey(row);
  return {
    key: ratingKey || JSON.stringify([row.media_type, normalizedTitle(title), year]),
    ratingKey, type: movie ? 'movie' : 'tv', title, year,
    thumb: meta?.thumb || (movie ? row.thumb : row.grandparent_thumb),
    historyThumb: movie ? row.thumb : row.grandparent_thumb,
    inLibrary: Boolean(meta),
    tmdbId: meta?.tmdbId || extractTmdbId(typeof row.guid === 'string' && movie ? [row.guid] : []),
  };
}

function requestMatch(request, title) {
  const item = request.media;
  if (!['movie', 'tv'].includes(item?.mediaType)) return 1;
  if (title.type !== item.mediaType) return 0;
  if (/^[1-9]\d*$/.test(String(item.ratingKey)) && /^[1-9]\d*$/.test(title.ratingKey)) {
    if (String(item.ratingKey) === title.ratingKey) return 4;
    // An external ID can still identify another library copy of the same title.
    if (!item.tmdbId || !title.tmdbId) return 0;
  }
  if (item.tmdbId && title.tmdbId) return String(item.tmdbId) === String(title.tmdbId) ? 3 : 0;
  const name = normalizedTitle(item.title || item.name || request.title || request.name);
  const year = yearOf(item.year || item.releaseDate || item.firstAirDate || request.year);
  const historyName = normalizedTitle(title.title);
  if (name && historyName && name !== historyName) return 0;
  if (year && title.year && year !== title.year) return 0;
  return name && historyName && year && title.year ? 2 : 1;
}

function matchRequests(requests, viewers, titles, range, firstPlays) {
  const seen = new Set();
  for (const request of requests) {
    const viewer = viewers.get(String(request.requestedBy?.plexId));
    const time = Date.parse(request.createdAt);
    if (!viewer || !(time >= range.start && time < range.end) || request.id == null || seen.has(String(request.id))) continue;
    seen.add(String(request.id));
    viewer.requests.made++;
    const matches = [...titles.values()].map(title => [title.key, requestMatch(request, title)]);
    const strong = matches.filter(([, score]) => score >= 3);
    const byName = matches.filter(([, score]) => score === 2);
    const keys = new Set((strong.length ? strong : byName.length === 1 ? byName : []).map(([key]) => key));
    const watched = [...keys].filter(key => viewer.titles.get(key)?.latest >= time);
    const uncertain = matches.filter(([key, score]) => score > 0 && !keys.has(key));
    if (!watched.length && uncertain.some(([key]) => viewer.titles.get(key)?.latest >= time)) {
      viewer.requestsUnknown = true;
    }
    if (!watched.length) continue;
    viewer.requests.watched++;
    for (const key of watched) {
      const first = firstPlays.get(key);
      if ([...keys].some(other => other !== key && (!firstPlays.has(other) || firstPlays.get(other).at <= first?.at))) continue;
      if (first?.userId === viewer.id && first.at >= time && first.at < range.end &&
          !uncertain.some(([other]) => !firstPlays.has(other) || firstPlays.get(other).at <= first.at)) {
        if (!viewer.firstRequest || first.at < viewer.firstRequest.at ||
            (first.at === viewer.firstRequest.at && key < viewer.firstRequest.key)) {
          viewer.firstRequest = { at: first.at, key };
          viewer.requests.first = titles.get(key).title;
        }
      }
    }
  }
}

function compute(rows, metadata, { range, animeSection, animeRows = new Set(), requests, firstPlays = new Map() }) {
  const viewers = new Map();
  const titles = new Map();
  const server = { plays: 0, seconds: 0, viewers: 0 };
  for (const row of rows) {
    if (!['movie', 'episode'].includes(row.media_type)) continue;
    const at = Number(row.date) * 1000;
    if (!(at >= range.start && at < range.end)) continue;
    const id = String(row.user_id ?? '');
    if (!/^\d+$/.test(id)) continue;
    if (!viewers.has(id)) viewers.set(id, {
      id, plays: 0, seconds: 0, titles: new Map(), days: new Map(), weekdays: new Map(),
      windows: new Map(), genres: new Map(), split: { Movies: 0, TV: 0, Anime: 0 },
      genrePlays: 0, splitPlays: 0, requests: { made: 0, watched: 0 },
    });
    const viewer = viewers.get(id);
    const seconds = Math.max(0, Number(row.duration ?? row.play_duration) || 0);
    const local = new Date(at);
    const started = Number(row.started) > 0 ? new Date(Number(row.started) * 1000) : local;
    viewer.plays++;
    viewer.seconds += seconds;
    server.plays++;
    server.seconds += seconds;
    increment(viewer.days, localDay(local));
    increment(viewer.weekdays, started.getDay());
    increment(viewer.windows, Math.floor(started.getHours() / 3));
    const key = titleKey(row);
    const meta = metadata[key];
    if (Array.isArray(meta?.genres)) {
      viewer.genrePlays++;
      for (const genre of new Set(meta.genres)) increment(viewer.genres, genre);
    }
    const section = row.section_id || meta?.section;
    const anime = animeSection && (String(section) === String(animeSection) || animeRows.has(historyRowId(row)));
    if (anime || !animeSection || section || row.media_type === 'movie') {
      viewer.split[anime ? 'Anime' : row.media_type === 'movie' ? 'Movies' : 'TV']++;
      viewer.splitPlays++;
    }
    const history = historyTitle(row, meta);
    const titleKeyForPlay = history.key;
    const existing = titles.get(titleKeyForPlay);
    if (!existing) titles.set(titleKeyForPlay, history);
    else {
      existing.title ||= history.title;
      existing.year ||= history.year;
      existing.tmdbId ||= history.tmdbId;
      existing.thumb ||= history.thumb;
      existing.historyThumb ||= history.historyThumb;
    }
    if (!viewer.titles.has(titleKeyForPlay)) viewer.titles.set(titleKeyForPlay, { plays: 0, seconds: 0, latest: 0 });
    const title = viewer.titles.get(titleKeyForPlay);
    title.plays++;
    title.seconds += seconds;
    title.latest = Math.max(title.latest, at);
  }
  if (requests) matchRequests(requests, viewers, titles, range, firstPlays);

  server.viewers = viewers.size;
  const cohort = [...viewers.values()].filter(v => v.plays >= 10).sort((a, b) => b.seconds - a.seconds);
  const ranks = new Map();
  if (cohort.length >= 3) {
    for (const [index, viewer] of cohort.entries()) {
      const position = index && viewer.seconds === cohort[index - 1].seconds ?
        ranks.get(cohort[index - 1].id).position : index + 1;
      ranks.set(viewer.id, {
        position, size: cohort.length,
        percentile: Math.round(100 * cohort.filter(other => other.seconds < viewer.seconds).length / (cohort.length - 1)),
      });
    }
  }

  const profiles = Object.fromEntries([...viewers.values()].map(viewer => {
    const top = [...viewer.titles].map(([key, { plays, seconds }]) => ({ ...titles.get(key), plays, seconds }))
      .filter(title => title.title)
      .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds || a.key.localeCompare(b.key, 'en'));
    const window = counts(viewer.windows)[0][0];
    const [time, persona] = windows[window];
    return [viewer.id, {
      plays: viewer.plays, seconds: viewer.seconds,
      show: top.find(title => title.type === 'tv'), movies: top.filter(title => title.type === 'movie').slice(0, 5),
      genres: viewer.genrePlays * 10 >= viewer.plays * 7 ? counts(viewer.genres).slice(0, 3) : null,
      genresPartial: viewer.genrePlays < viewer.plays,
      split: viewer.splitPlays * 10 >= viewer.plays * 7 ? viewer.split : null,
      records: records(viewer.days), habits: { day: weekday[counts(viewer.weekdays)[0][0]], time, persona, window },
      rank: ranks.get(viewer.id), requests: viewer.requests.made ?
        { ...viewer.requests, watched: viewer.requestsUnknown ? null : viewer.requests.watched } : null,
    }];
  }));
  return { profiles, server: server.viewers >= 3 ? server : null };
}

module.exports = { DEFAULT_SETTINGS, localDay, parseSettings, isOpen, edition, closeExclusive, friendlyName, titleKey, historyRowId, historyTitle, requestMatch, compute };
