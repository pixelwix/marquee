(() => {
  const date = (day, opts = { month: 'long', day: 'numeric', year: 'numeric' }) =>
    new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
  const monthDay = day => date(day, { month: 'long', day: 'numeric' });
  const count = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const hours = seconds => (seconds / 3600).toLocaleString('en-US', {
    maximumFractionDigits: seconds >= 36000 ? 0 : 1,
  });

  function dateRange(start, end) {
    if (start === end) return monthDay(start);
    return monthDay(start) + '–' + (start.slice(0, 7) === end.slice(0, 7) ? Number(end.slice(8)) : monthDay(end));
  }

  function splitPercentages(types) {
    const total = types.reduce((sum, [, value]) => sum + value, 0);
    if (!total) return types.map(() => 0);
    const exact = types.map(([, value]) => value * 100 / total);
    const rounded = exact.map(Math.floor);
    const remaining = 100 - rounded.reduce((sum, value) => sum + value, 0);
    const order = exact.map((value, index) => ({ index, remainder: value - rounded[index] }))
      .sort((a, b) => b.remainder - a.remainder);
    for (const { index } of order.slice(0, remaining)) rounded[index]++;
    return rounded;
  }

  function lightHeading(seconds) {
    if (seconds < 3600) return 'You watched for under an hour';
    const whole = Math.round(seconds / 3600);
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
    return 'You watched for ' + (words[whole] || count(whole)) + (whole === 1 ? ' hour' : ' hours');
  }

  function lightFavorite(show, movie) {
    if (!show) return movie && { kind: 'movie', title: movie.title };
    if (!movie || show.plays > movie.plays || (show.plays === movie.plays && show.seconds >= movie.seconds)) {
      return { kind: 'show', title: show.title };
    }
    return { kind: 'movie', title: movie.title };
  }

  function coverRect(image, width, height) {
    const { naturalWidth, naturalHeight } = image || {};
    if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || naturalWidth <= 0 || naturalHeight <= 0) return null;
    const scale = Math.max(width / naturalWidth, height / naturalHeight);
    const drawnWidth = naturalWidth * scale;
    const drawnHeight = naturalHeight * scale;
    return [(width - drawnWidth) / 2, (height - drawnHeight) / 2, drawnWidth, drawnHeight];
  }

  function fittedFont(ctx, text, font, max) {
    ctx.font = font;
    const width = ctx.measureText(text).width;
    if (width <= max) return font;
    return font.replace(/(\d+)px/, (_, size) => Math.max(1, Math.floor(Number(size) * max / width)) + 'px');
  }

  function addViewerOptions(select, viewers) {
    for (const { id, name } of viewers) {
      const option = select.ownerDocument.createElement('option');
      option.value = id;
      option.textContent = name;
      select.add(option);
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { splitPercentages, hours, dateRange, lightHeading, lightFavorite, coverRect, fittedFont, addViewerOptions };
    return;
  }

  const app = document.getElementById('year-recap');
  const params = new URLSearchParams(location.search);
  const preview = params.get('preview');
  const settingsView = params.has('settings');
  const back = preview || settingsView ? '/year-recap.html?settings' : '/';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const duration = 8500;
  let story;
  let cards;
  let index = 0;
  let paused = false;
  let gesture;
  let elapsed = 0;
  let lastFrame = 0;
  let frame;
  let png;

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, char =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  const ordinal = n => n + ({ one: 'st', two: 'nd', few: 'rd' }[new Intl.PluralRules('en', { type: 'ordinal' }).select(n)] || 'th');
  const number = (value, unit) => `<div class="hero-number">${esc(value)}</div><div class="unit">${esc(unit)}</div>`;
  const heading = (label, title) => `<div class="eyebrow">${esc(label)}</div><h1 tabindex="-1">${esc(title)}</h1>`;
  const tile = (value, label) => `<div class="tile"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`;
  const metrics = (...tiles) => `<div class="tiles">${tiles.join('')}</div>`;
  const poster = item => yearRecapPoster(item, 'print');
  const brand = name => `<span class="brand"><span class="mark" aria-hidden="true">▶</span><span>${esc(name)}</span></span>`;
  const canMove = () => !reduced.matches && params.get('motion') !== 'off';
  const status = text => { app.querySelector('.status').textContent = text; };

  async function call(endpoint, method = 'GET', body) {
    const options = { method, cache: 'no-store' };
    if (body) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetch('/api/year-recap' + endpoint, options);
    const data = await response.json().catch(() => ({}));
    return { code: response.status, ok: response.ok, data };
  }

  function calendar(records) {
    const { day, streak } = records;
    const month = day.slice(0, 7);
    const first = new Date(month + '-01T12:00:00Z');
    const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    let cells = '<span class="blank"></span>'.repeat(first.getUTCDay());
    for (let n = 1; n <= days; n++) {
      const cell = month + '-' + String(n).padStart(2, '0');
      const style = cell === day ? 'peak' : cell >= streak.start && cell <= streak.end ? 'streak' : '';
      cells += `<span class="${style}">${n}</span>`;
    }
    return `<div class="calendar" aria-hidden="true"><div class="unit">${date(month + '-01', { month: 'long', year: 'numeric' })}</div>
      <div class="calendar-week">${[...'SMTWTFS'].map(letter => `<span>${letter}</span>`).join('')}</div>
      <div class="calendar-grid">${cells}</div></div><p>${date(day)} · ${streak.days}-day viewing streak, ${dateRange(streak.start, streak.end)}</p>`;
  }

  function buildCards(profile) {
    const { name, year, plays, seconds, movies, show, genres, split, records, habits, rank, requests, server } = profile;
    const art = [show, ...movies].filter(Boolean).slice(0, 3);
    const greeting = profile.greeting ? `, ${esc(profile.greeting)}` : '';
    const cutoff = `<p class="snapshot">As of ${date(profile.asOf)} · Updates through ${monthDay(profile.close)}</p>`;
    const intro = ['Opening credits', 'intro', '#773521', `<div class="eyebrow">${year} viewing recap</div><h1 tabindex="-1">Your Year<br>on ${esc(name)}</h1>` +
      (art.length ? `<div class="collage">${art.map(poster).join('')}</div>` : '') +
      (plays ? `<p>A year on your screen${greeting}.</p>` : `<p>A quiet year on your screen${greeting}. You had no Plex plays this year.</p>`) + cutoff +
      (profile.requestsUnavailable && plays >= 10 ? '<p class="snapshot">Request history is unavailable.</p>' : '')];
    if (!plays) return [intro];
    const summary = ['Share card', 'summary', '#572b20', `<h1 class="sr-only" tabindex="-1">Your Year on ${esc(name)}</h1>
      <canvas class="summary-image" width="1080" height="1920" role="img" aria-label="${esc(`Your Year on ${name}. ${hours(seconds)} hours watched, ${count(plays)} plays. ${(show || movies[0])?.title || ''}`)}"></canvas>
      <div class="actions"><button class="primary" data-action="save" disabled>Save image</button>
      <button data-action="share" disabled>Share</button><button data-action="replay">Replay</button></div><p class="status" role="status"></p>`];
    const watched = `<div class="watch-ring">${number(hours(seconds), 'hours watched')}</div>`;
    if (plays < 10) {
      const favorite = lightFavorite(show, movies[0]);
      const playCount = count(plays) + (plays === 1 ? ' play' : ' plays');
      return [intro, ['Your year', 'time', '#174e5e', heading('Your year', lightHeading(seconds)) + watched +
        (favorite ? `<p>Across ${playCount}, your most-played ${favorite.kind} was <strong>${esc(favorite.title)}</strong>.</p>` :
          `<p>${playCount} this year.</p>`)], summary];
    }

    const items = [intro, ['Your year', 'time', '#713b18', heading('Your year', 'Time well spent') + watched +
      metrics(tile(count(seconds / 86400), 'days of watch time'), tile(count(plays), 'plays'))]];
    if (show) items.push(['Top show', 'show', '#52277b', heading('Top show', show.title) +
      `<div class="showcase">${poster(show)}</div>` + metrics(tile(count(show.plays), 'episode plays'), tile(hours(show.seconds), 'hours watched'))]);
    if (movies.length) items.push(['Top movies', 'movies', '#693929', heading('Top ' + movies.length + (movies.length === 1 ? ' movie' : ' movies'), 'Back for another showing') +
      '<ol class="movie-list">' + movies.map(item => `<li>${poster(item)}<strong>${esc(item.title)}</strong><span>${count(item.plays)} ${item.plays === 1 ? 'play' : 'plays'}</span></li>`).join('') + '</ol>']);
    if (genres?.length || split) {
      const genreBars = genres?.length ? '<div class="genre-bars">' + genres.map(([label, value]) =>
        `<div><strong>${esc(label)}</strong><span>${count(value)} plays</span><i aria-hidden="true" data-scale="${value / genres[0][1]}"></i></div>`).join('') + '</div>' : '';
      const types = split ? Object.entries(split) : [];
      const percentages = splitPercentages(types);
      const typeBar = split ? '<div class="unit">Share of plays</div><div class="split" aria-hidden="true">' +
        types.map(([label, value]) => `<i class="type-${label}" data-weight="${value}"></i>`).join('') + '</div><div class="legend">' +
        types.map(([label], index) => `<span><i class="type-${label}"></i>${label} ${percentages[index]}%</span>`).join('') + '</div>' : '';
      items.push(['Taste', 'taste', '#254e46', heading('Taste', 'What you tuned into') + genreBars +
        (genres?.length && profile.genresPartial ? '<p class="snapshot">Based on titles still in the library</p>' : '') + typeBar]);
    }
    if (records) items.push(['Biggest binge', 'binge', '#782940', heading('Biggest binge', 'Just one more') +
      number(count(records.plays), 'plays on your busiest day') + calendar(records)]);
    if (habits) items.push(['Habits', 'habits', '#27377b', heading('Viewing habits', habits.persona) +
      `<div class="clock" data-window="${habits.window}" aria-hidden="true"><span>12</span><span>3</span><span>6</span><span>9</span><i></i></div>` +
      metrics(tile(habits.day, 'favorite day'), tile(habits.time, 'favorite time'))]);
    if (rank) items.push(['Rank', 'rank', '#64511b', heading('Family rank', 'Your place this year') +
      number('#' + rank.position, 'of ' + rank.size + ' active viewers') +
      `<div class="percentile"><strong>${ordinal(rank.percentile)} percentile</strong><div class="percentile-track" aria-hidden="true"><i data-scale="${rank.percentile / 100}"></i></div><div class="legend"><span>0th</span><span>100th</span></div></div><p>Ranked by hours watched.</p>`]);
    if (requests) items.push(['Requests', 'requests', '#5c3c1c', heading('Also this year · Requests', 'You picked the program') +
      `<div class="stub">${metrics(tile(count(requests.made), 'requests made'), requests.watched == null ? '' : tile(count(requests.watched), 'requests you watched'))}
      ${requests.first ? `<div class="inset"><b>First to watch</b><span>You started ${esc(requests.first)} before any other viewer.</span></div>` : ''}</div>`]);
    if (server) items.push(['Together', 'together', '#185566', heading('Together', 'The whole server') +
      `<div class="server-total">${number(hours(server.seconds), 'hours watched across the server')}</div>` +
      metrics(tile(count(server.plays), 'plays'), tile(count(server.viewers), 'active viewers'))]);
    return [...items, summary];
  }

  function animate(now) {
    const delta = Math.min(100, now - lastFrame);
    lastFrame = now;
    if (!paused && !gesture && !document.hidden && canMove()) elapsed += delta;
    if (elapsed >= duration) return go(index + 1);
    const progress = app.querySelector('[data-current]');
    progress.style.width = (elapsed / duration * 100) + '%';
    frame = requestAnimationFrame(animate);
  }

  function updatePause() {
    const button = app.querySelector('[data-action=pause]');
    app.firstElementChild.classList.toggle('motion', canMove());
    button.disabled = !canMove() || index === cards.length - 1;
    button.textContent = paused ? '▶' : 'Ⅱ';
    button.setAttribute('aria-label', paused ? 'Resume story' : 'Pause story');
  }

  function go(next, focus = false) {
    if (next < 0 || next >= cards.length) return;
    index = next;
    elapsed = 0;
    lastFrame = performance.now();
    cancelAnimationFrame(frame);
    const [label, theme, glow, body] = cards[index];
    const final = index === cards.length - 1;
    history.replaceState(null, '', '#card=' + (index + 1));
    app.innerHTML = `<section class="screen story theme-${theme}${canMove() ? ' motion' : ''}" aria-label="${esc('Your Year on ' + story.name)}">
      <header class="story-head"><div class="progress" aria-hidden="true">${cards.map((_, n) => `<span class="segment"><i ${n === index ? 'data-current' : ''} class="${n < index || final ? 'complete' : ''}"></i></span>`).join('')}</div>
      <div class="topline">${brand(story.name)}
      <div><button class="icon" data-action="pause"></button> <a class="icon close" href="${back}" aria-label="Close story">✕</a></div></div></header>
      <article class="card" tabindex="0" aria-label="${label}">${body}</article>
      <footer class="story-foot"><button data-action="prev" aria-label="Previous card" ${index ? '' : 'disabled'}>←</button>
      <span class="small" aria-live="polite">${index + 1} / ${cards.length} · ${label}</span>
      <button data-action="next" aria-label="Next card" ${final ? 'disabled' : ''}>→</button></footer></section>`;
    loadYearRecapPosters(app);
    app.firstElementChild.style.setProperty('--glow', glow);
    for (const bar of app.querySelectorAll('[data-scale]')) bar.style.transform = 'scaleX(' + bar.dataset.scale + ')';
    for (const bar of app.querySelectorAll('[data-weight]')) bar.style.flexGrow = bar.dataset.weight;
    const clock = app.querySelector('.clock');
    if (clock) {
      const start = (Number(clock.dataset.window) % 4) * 90;
      clock.style.setProperty('--clock-start', start + 'deg');
      clock.style.setProperty('--clock-hand', (start + 45) + 'deg');
    }
    updatePause();
    if (!final) frame = requestAnimationFrame(animate);
    const canvas = app.querySelector('canvas');
    if (canvas) {
      png = null;
      drawSummary(canvas).then(blob => {
        if (!canvas.isConnected) return;
        png = blob;
        for (const button of app.querySelectorAll('[data-action=save], [data-action=share]')) button.disabled = false;
      }).catch(() => { if (canvas.isConnected) status('Could not create the share image.'); });
    }
    if (focus) app.querySelector('h1').focus({ preventScroll: true });
  }

  function loadPoster(item) {
    return new Promise(resolve => {
      if (!item.poster) return resolve(null);
      const image = new Image();
      const timeout = setTimeout(() => resolve(null), 6500);
      image.onload = () => { clearTimeout(timeout); resolve(image); };
      let backup = item.backupPoster;
      image.onerror = () => {
        if (backup) {
          image.src = backup;
          backup = null;
        } else {
          clearTimeout(timeout);
          resolve(null);
        }
      };
      image.src = item.poster;
    });
  }

  async function drawSummary(canvas) {
    const { name, year, show, movies, asOf, close, seconds, plays } = story;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, 1080, 1920);
    gradient.addColorStop(0, '#64321d');
    gradient.addColorStop(.7, '#210f19');
    gradient.addColorStop(1, '#100d11');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1080, 1920);
    ctx.strokeStyle = '#b66f3d';
    ctx.lineWidth = 3;
    ctx.strokeRect(38, 38, 1004, 1844);
    ctx.textBaseline = 'top';
    const amber = '#ffad58';
    function write(value, x, y, font, color = '#fff3e5', max = 932) {
      ctx.font = fittedFont(ctx, value, font, max);
      ctx.fillStyle = color;
      ctx.fillText(value, x, y);
    }
    write(name.toUpperCase() + ' / ' + year, 72, 78, 'bold 39px monospace', amber);
    write('Your Year', 65, 142, '900 158px sans-serif');
    write('on ' + name, 65, 290, '900 158px sans-serif', amber);
    write(hours(seconds), 62, 1070, '900 235px sans-serif', amber, 545);
    write('HOURS WATCHED', 76, 1306, 'bold 39px monospace');
    write(count(plays), 655, 1150, '900 112px sans-serif', '#fff3e5', 340);
    write('PLAYS', 662, 1306, 'bold 39px monospace');
    ctx.fillStyle = '#b66f3d';
    ctx.fillRect(73, 1430, 934, 3);
    const top = show || movies[0];
    if (top) {
      write(show ? 'TOP SHOW' : 'TOP MOVIE', 74, 1495, 'bold 35px monospace', amber);
      write(top.title, 73, 1560, 'bold 65px sans-serif');
    }
    write('As of ' + date(asOf) + ' · Updates through ' + monthDay(close), 74, 1768, '34px sans-serif', '#e4b78d');
    const art = await Promise.all([show, movies[0]].filter(Boolean).map(async item => {
      const image = await loadPoster(item);
      return { title: item.title, image, rect: coverRect(image, 360, 540) };
    }));
    const positions = art.length === 1 ? [[360, 485, 0]] : [[155, 503, -.07], [565, 479, .07]];
    art.forEach(({ title, image, rect }, n) => {
      const [x, y, angle] = positions[n];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = '#100b13';
      ctx.fillRect(-6, -6, 372, 552);
      ctx.beginPath();
      ctx.rect(0, 0, 360, 540);
      ctx.clip();
      if (rect) {
        ctx.drawImage(image, ...rect);
      } else {
        const paper = ctx.createLinearGradient(0, 0, 360, 540);
        paper.addColorStop(0, '#854f50');
        paper.addColorStop(1, '#2c1835');
        ctx.fillStyle = paper;
        ctx.fillRect(0, 0, 360, 540);
        ctx.strokeStyle = '#c9895d';
        ctx.strokeRect(15, 15, 330, 510);
        ctx.textAlign = 'center';
        write('▶', 180, 100, 'bold 42px sans-serif', amber, 280);
        const lines = title.match(/.{1,18}(?:\s|$)|.{1,18}/gu) || [];
        lines.slice(0, 6).forEach((line, index) => {
          write(line.trim() + (index === 5 && lines.length > 6 ? '…' : ''), 180, 245 + index * 38, 'bold 34px sans-serif', '#fff3e5', 280);
        });
      }
      ctx.restore();
    });
    return new Promise((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png'));
  }

  async function exportSummary(share) {
    if (!png) return;
    const slug = story.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plex';
    const file = new File([png], `your-year-on-${slug}-${story.year}.png`, { type: 'image/png' });
    if (share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(png);
    const link = document.createElement('a');
    link.download = file.name;
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    if (app.querySelector('.status')) status('PNG download started.');
  }

  async function openStory() {
    const endpoint = preview ? '/owner/preview/' + encodeURIComponent(preview) : '/story';
    let result = await call(endpoint);
    while (result.code === 202) {
      app.innerHTML = `<section class="screen panel"><p role="status">Preparing viewing history…</p><a href="${back}">Back</a></section>`;
      await new Promise(resolve => setTimeout(resolve, 3500));
      result = await call(endpoint + (preview ? '?poll=1' : ''));
    }
    if (result.code === 401 && !preview) return location.replace('/?year-recap=1');
    if (!result.ok) return unavailable(result);
    story = result.data;
    cards = buildCards(story);
    document.title = 'Your Year on ' + story.name;
    const requested = Number(location.hash.match(/^#card=(\d+)$/)?.[1]) || 1;
    go(Math.min(cards.length, Math.max(1, requested)) - 1, true);
  }

  function unavailable(result) {
    const message = result?.data.error || (result?.code === 404 ?
      'This recap is unavailable.' : 'Could not load the recap. Try again in a moment.');
    app.innerHTML = `<section class="screen panel"><h1>Your Year</h1><p>${esc(message)}</p><a href="${settingsView ? '/admin' : back}">Back</a></section>`;
  }

  async function ownerSettings() {
    const response = await call('/owner/settings');
    if (!response.ok) return unavailable(response);
    const config = response.data;
    app.innerHTML = `<section class="screen panel settings-panel"><a href="/admin">← Admin</a>
      <div class="settings-brand">${brand(config.displayName)}</div><div class="eyebrow">Settings</div><h1 id="year-title">Your Year on ${esc(config.displayName)}</h1>
      <p class="credit" id="year-edition"></p><form>
      <label class="toggle"><input name="enabled" type="checkbox"> <span id="year-enable-label">Enable Your Year on ${esc(config.displayName)}</span></label>
      <fieldset><legend>Availability</legend><label>Opens<input name="open" type="date" required></label>
      <label>Closes after<input name="close" type="date" required></label>
      <label>Server-name override<input name="name" type="text" maxlength="80" placeholder="Use the server’s friendly name"></label></fieldset>
      <button type="submit">Apply settings</button>
      <fieldset><legend>Owner preview</legend><label>Preview as<select name="viewer"><option value="${esc(config.ownId)}">My account</option></select></label>
      <button type="button" data-action="preview">Preview story</button></fieldset>
      <fieldset><legend>Announcement</legend><div class="actions"><button type="button" data-action="test">Send test to me</button>
      <button type="button" class="primary" data-action="announce" disabled>Send announcement</button></div>
      <p id="year-delivery" aria-live="polite"></p></fieldset>
      <p class="status" role="status"></p></form></section>`;
    const form = app.querySelector('form');
    const fields = form.elements;
    fields.enabled.checked = config.enabled;
    fields.open.value = config.open;
    fields.close.value = config.close;
    fields.name.value = config.name;
    let edited = false;
    let saved = config;
    const delivery = app.querySelector('[data-action=announce]');
    const updateTitle = () => {
      const title = 'Your Year on ' + saved.displayName;
      document.title = title + ' · Settings';
      app.querySelector('#year-title').textContent = title;
      app.querySelector('#year-enable-label').textContent = 'Enable ' + title;
      app.querySelector('.settings-brand .brand span:last-child').textContent = saved.displayName;
      app.querySelector('#year-edition').textContent = saved.open.slice(0, 4) + ' viewing recap';
    };
    async function refreshDelivery() {
      const { data, ok } = await call('/owner/delivery');
      delivery.disabled = edited || !data.active || !ok || !data.tested || data.running;
      app.querySelector('#year-delivery').textContent = ok ?
        `${data.sent} sent · ${data.sending} sending · ${data.failed} failed${data.running ? ' · Batch in progress' : ''}` :
        'Delivery status is unavailable.';
      if (data.running) setTimeout(() => refreshDelivery().catch(() => {}), 2500);
    }
    form.addEventListener('input', event => {
      if (event.target.name === 'viewer') return;
      edited = true;
      delivery.disabled = true;
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('[type=submit]');
      button.disabled = true;
      try {
        const result = await call('/owner/settings', 'PUT', {
          enabled: fields.enabled.checked, open: fields.open.value, close: fields.close.value, name: fields.name.value,
        });
        if (!result.ok) return status(result.data.error || 'Could not save settings.');
        saved = result.data;
        edited = false;
        status('Settings saved.');
        updateTitle();
        await refreshDelivery();
      } catch {
        status('Could not save settings.');
      } finally {
        button.disabled = false;
      }
    });
    form.addEventListener('click', async event => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const { action } = button.dataset;
      if (action === 'preview') return location.assign('/year-recap.html?preview=' + encodeURIComponent(fields.viewer.value));
      if (edited) return status('Apply your settings first.');
      if (action === 'announce' && !confirm('Send this edition’s announcement to eligible subscribers now?')) return;
      button.disabled = true;
      try {
        const result = await call('/owner/' + (action === 'test' ? 'test-email' : 'announce'), 'POST',
          action === 'announce' ? { confirm: true } : {});
        status(result.data.error || (result.data.sent ? 'Test sent.' : result.data.started ? 'Announcement started.' : 'The email request failed.'));
        await refreshDelivery();
      } catch {
        status('The email request failed.');
      } finally {
        if (action === 'test') button.disabled = false;
      }
    });
    updateTitle();
    refreshDelivery().catch(() => {});
    call('/owner/viewers').then(({ data, ok }) => {
      if (!ok) return;
      addViewerOptions(fields.viewer, data.viewers);
    }).catch(() => {});
  }

  app.addEventListener('click', event => {
    if (!cards) return;
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'prev') go(index - 1, true);
    if (action === 'next') go(index + 1, true);
    if (action === 'replay') go(0, true);
    if (action === 'pause') {
      paused = !paused;
      updatePause();
    }
    if (action === 'save' || action === 'share') exportSummary(action === 'share');
  });
  document.addEventListener('keydown', event => {
    if (!cards || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') go(index - 1, true);
    if (event.key === 'ArrowRight') go(index + 1, true);
    if (event.key === 'Escape') location.assign(back);
  });
  app.addEventListener('pointerdown', event => {
    if (!cards || !event.isPrimary || event.target.closest('a, button')) return;
    gesture = { x: event.clientX, y: event.clientY, at: performance.now() };
  });
  window.addEventListener('pointerup', event => {
    if (!gesture || !event.isPrimary) return;
    const { x, y, at } = gesture;
    gesture = null;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    if (Math.abs(dx) > 35 && Math.abs(dx) > Math.abs(dy)) go(index + (dx < 0 ? 1 : -1));
    else if (Math.abs(dx) < 8 && Math.abs(dy) < 8 && performance.now() - at < 250) {
      if (x < innerWidth * .4) go(index - 1);
      if (x > innerWidth * .6) go(index + 1);
    }
  });
  window.addEventListener('pointercancel', () => { gesture = null; });
  reduced.addEventListener('change', () => { if (cards) updatePause(); });
  (settingsView ? ownerSettings() : openStory()).catch(() => unavailable());
})();
