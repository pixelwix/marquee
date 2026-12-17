# Session Log

Newest first. One entry per working session: goal, changes, validation, handover.
Per-version detail lives in `TODO.md`; this file is the handover between sessions.

### Session 2026-12-16 — v1.95.4 and v1.95.5: Scene Releases posters

- **Goal**: owner: the new admin Library page showed no movie posters in Marquee Scene Releases.
- **Cause**: scnsrc.me feed items often carry no image, so rows had a blank poster.
- **v1.95.4** (bb77653): `lib/sceneReleases.js` `fillMissingPosters` asks Radarr `/api/v3/movie/lookup` (TMDB `remoteUrl`), matches on title and year within one, 15 lookups per pass, a miss is remembered 24 h (`posterTried`).
- **v1.95.5** (dfeced1): 1.95.4 only covered items in the current feed, and 25 of the 53 stored releases had dropped out of it. A second pass now runs over the merged stored list. My pre-deploy dry run looked up the whole stored list, so it did not catch the gap.
- **Validation**: `npm test` 540 of 540. Live as 1.95.5; stored blanks went 25 to 11 to 3; Chrome shows 35 of 38 rows with posters, none broken.
- **Left blank**: "The Faithful Gathering", "Manny Halleys...", "Holy Future/Holy Father" (Radarr has no match; retried daily). A manual override was offered, not built.
- **Note**: this log commit is itself a push to `main`, so it rebuilds the container once more.


### Session 2026-12-10 — v1.95.1: Storage card on the admin Overview

- **Goal**: owner noticed the approved mockup had a storage bar card in the Overview (not the hero) that the redesign lacked.
- **Change**: v1.95.1 adds the Storage card (CH.05) above Health in a right-hand `.ov-stack`; one slim meter per volume, fullest first, amber at 90% used, fed by the same `/api/owner/diskspace` data as the hero gauges (`renderOverviewStorage` inside `loadDiskSpace`). Commit 1255bcd.
- **Validation**: `npm test` 531 of 531 (new `test/adminOverviewStorage.test.js`); live as 1.95.1; checked in the browser at desktop width, real numbers shown.
- **Not verified**: phone width and the OLED/Midnight Cyber themes; the rest of the mockup's Overview was not re-compared line by line (offered).
- **Other work that day** (homelab, details in homelab-ops SESSION_LOG): BookOrbit auto-provision, OPDS-via-Plex gateway in plex-sso, scripts-agent "Check log" fix.
- **v1.95.2 (later the same session)**: owner felt the Overview was "off" from the mockup. Rendered the style-A mockup (`admin-styles.html`) with headless Chromium from the file (no server) and compared with the live page at 1568 px. Drift found and fixed: summary tiles were one joined bar without trend lines (now four cards with state-coloured top edge, number and trend line); Alerts was full width with a 50/50 split below (now Needs attention + Waiting on you in a 1.65fr left column, Storage + Health right, one column under 1080px); CH.xx card tags replaced by plain titles with divider and right-hand note/count. Trend lines use per-browser samples in localStorage (`marquee-admin-trends`, one per 5 min, newest 48; helper `public/adminTrend.js`, flat until two samples). Commit 088c911, `npm test` 536 of 536, live as 1.95.2 and checked in the browser.
- **Left different on purpose**: Waiting on you keeps a Review link (mockup shows inline Approve/Decline); the site's own 912 px container is narrower than the mockup's 1360; the hero keeps the site layout with the headline as a greeting below it.
- **Not verified**: alert rows against the mockup (no open alerts to look at), phone width, OLED/Midnight Cyber themes, pages other than the Overview.
- **v1.95.3 (same session, owner asked to check alert rows and phone width)**: no open alerts to look at and the docker Chrome window would not resize (innerWidth stayed 1920), so I rendered the real `public/` files in headless Chromium (playwright from `comicbookshelf/node_modules`, Chromium 1140 via executablePath) with a routed fake origin and stubbed API data at 390 px and 1568 px. Phone: no sideways scroll, tiles 2x2, columns stack, alert actions wrap. Alert rows brought to the mockup: flat tinted 34 px badges (added `books`, `uptimeKuma`, `marquee` to `APP_ICONS`), no title dot, quiet Dismiss, primary autofix button, no underline on Review, gap between severity stripe and badge. Commit 99b0f95, `npm test` 536 of 536, live as 1.95.3.
- **Not verified**: OLED/Midnight Cyber themes, other admin pages on a phone, anything against real (non-stub) alert data. A local HTTP server for the mockup was refused by the classifier, so I used file:// rendering instead.

### Session 2026-12-09 (night) — v1.92.1 to v1.95.0: admin pages follow the new Overview look

- **Goal**: owner said the admin looked "a bit bland" and that the built page differed from the approved mockup; chose style A (rich status) in the site's own UI, then asked for every other tab to be redesigned too.
- **Releases**: v1.93.0 richer Overview (greeting, status-edge tiles, Waiting on you, Health, severity stripes, library search, grouped nav); v1.93.1 fix for a CSS closing brace I dropped when merging subagent branches in v1.92.0 (it made the browser ignore later styles; `test/cssBalanced.test.js` now guards it); v1.94.0 Requests & Issues and the System pages (Services, Status, Scripts, Audit Log) redesigned by subagent worktrees, one CSS/JS file per page (`public/admin-requests|library|system|people.css/.js`).
- **Validation**: `npm test` 529 of 529 at v1.95.0; Overview checked live in the browser (desktop). Subagents checked their pages in headless Chromium with stubbed data at 1280 and 400 wide.
- **Not verified**: the v1.94.0 pages on the live site, phone width and the OLED/Midnight Cyber themes on the real data.
- **v1.95.0 (shipped)**: the two resumed subagent worktrees (Library & Downloads, People & content) finished after the limit reset; I reviewed and merged them (no conflicts, 529 of 529 tests, no duplicate ids), released, removed all four subagent worktrees and branches. Checked live at desktop width in the light theme: Requests & Issues, Library & Downloads, Services & Health, Sign-ins & Invites, Privacy & Visibility.
- **Not verified live**: Notice Board, Newsletter, System Status, Scheduled Scripts, Audit Log pages; phone width; OLED and Midnight Cyber themes.
- **Handover**: each page shows its title twice (new header plus the card's CH.xx label), owner may want one removed; the Stream Origins privacy switch is now inert (panel retired in v1.92.1), consider removing it; shared `.pill-btn` border is nearly invisible on dark themes; sign-in rows have no device/location (needs a server change); admin.js runs a page's loader before the per-page scripts load on a direct `#hash` open (subagent workaround in place). Earlier open items stand (movie-audit-review/movie-compliance/reality-defaults crons, Maas #11-#13, Uptime Kuma monitor 22).

---

### Session 2026-12-09 (evening) — v1.88.1 to v1.92.1: admin page redesign

- **Goal**: owner asked for a redesign of the whole admin page (too long, cramped Settings popup, hard to see what needs attention, inconsistent), plus a clean-up of Scheduled Scripts and Scene Releases.
- **How**: static mockup first (approved with "as long as it fits the current UI and works on mobile"), then one release per piece. Three subagent worktrees did the last three pieces in parallel (alert grouping, panel tabs, Settings as pages); I reviewed the diffs, merged (two append-only CSS conflicts, both blocks kept) and shipped as one release.
- **Releases (all pushed, Dockhand deployed, live container version checked)**: v1.88.1 Scene Releases hides movies Radarr already has; v1.89.0/.1 Scheduled Scripts as a grouped, filterable list (fix: rows collapsed by default); v1.90.0 section navigation (sidebar, pill bar on phones, hash routes); v1.91.0 Overview summary strip + nav count badges; v1.92.0 Settings popup replaced by sidebar pages, Requests and Library panels tabbed, related alerts grouped (`lib/alertGroups.js`), and a fix for the server regex that strips the Origins panel (broken by v1.90.0's `data-section`); v1.92.1 Stream Origins panel retired from the admin page (server code and privacy toggle left in place).
- **Media server (CT102)**: the movie-replacements and library-hevc cron files were moved to `/mnt/docker/scripts/archive/cron-disabled-20261209` (scripts and logs kept; move back to `/etc/cron.d` to restore).
- **Validation**: `npm test` 476 of 476 at v1.92.1. Checked live in the browser at phone width: nav pills, Overview strip numbers, Requests tabs with counts, Scripts page. Subagents also ran headless-Chromium checks against stub data.
- **Not verified**: desktop sidebar layout, the "+N related" alert chip with real grouped alerts, Library tabs and the other new Settings pages on the live site, other themes.
- **Next steps / Handover**: owner to look at desktop and report visual issues; Library tabs have no count badges; year-recap "Back" links still go to `/admin`; owner to say whether movie-audit-review, movie-compliance and reality-defaults crons should go too; earlier open items (IPTorrents cookie, Maas #11-#13, Uptime Kuma monitor 22) still stand.

---

### Session 2026-12-09 (later) — v1.85.0 to v1.88.0: indexer Test, import reasons, Comics tile, stuck requests, Audiobooks panel

- **Goal**: build the four ideas from the 12-09 review, then tidy the new dashboard panels at the owner's word.
- **How**: four isolated subagent worktrees (indexer Test button, import block reason, Comics tile, stuck audiobook requests), each code and tests only; I reviewed every diff, merged them into main and bumped versions myself. Review caught two real bugs the workers' tests missed: the import-reason hint was written in the issue-row function (undefined variable, would have thrown on every issue row) and `.com` was matched as an executable; the indexer route required `express-rate-limit`, which is not installed (would have crashed startup; its tests never loaded the route). Fixed, added tests incl. a route load test.
- **Releases (all pushed to main, Dockhand deployed, live container checked)**: v1.85.0 admin indexer Test button (Prowlarr, then Sonarr/Radarr; expired-login and 429 messages; owner-only, rate limited, audited, safe-mode refused); v1.85.1 blocked-import alerts show the reason, force import hidden and refused for executable releases (no blocklist/delete button, per the standing 2026-08-13 rule); v1.86.0 New in Comics tile (optional `BOOKORBIT_COMICS_LIBRARY_ID`, owner has set it to the comics library, id 4); v1.87.0 stuck audiobook requests (admin warning alert, marked in pending list; sync now bumps `updated_at` only on status change); v1.87.1 Comics tile fixes (fixed card size, no duplicate title link, panel numbers); v1.88.0 Audiobooks moved out of Recently Added into its own panel, numbering follows visible panels. Commits ea66066, b02d80b, 6479118.
- **Validation**: `npm test` 460 of 460 at v1.88.0 (436 at the start of the session); each release checked live in the browser (tile sizes, panel labels, audiobook info card opens). Worker worktrees and branches removed after merge. After the v1.88.0 deploy the site showed a plain 404 for about a minute while the new container started, then recovered.
- **Not verified**: the indexer Test button and the import-reason row were not exercised in a browser or against live Prowlarr/Sonarr/Radarr; the Comics tile was built against shapes copied from the audiobook code (it works live); the stuck-requests alert not yet seen with real data (legacy request #13 should show).
- **Next steps / Handover**: approve Maas requests #11, #12 in BookOrbit; decide request #13 and the Uptime Kuma abs monitor (id 22); remove old ABS/RMAB code and settings after the data is deleted (about early January); optional: Comics tile fetches only the newest 200 issues, so a bulk import of more than 200 can crowd out older series.

---

### Session 2026-12-09 — v1.84.4 audiobook health card without ReadMeABook

- **Goal**: clear two leftovers from the 12-06 handover: the health card still tied to ReadMeABook (RMAB, retired), and old audiobook monitors.
- **Changes**: `lib/serviceHealth.js` `checkAudiobooks()` no longer checks RMAB when BookOrbit is configured (a stopped RMAB could turn the card red); new test in `test/bookOrbitClient.test.js` (fails without the fix); version 1.84.4 in `package.json`, `package-lock.json`, `TODO.md` (section + glance line). Commit a5828d5 pushed to main; Dockhand deployed, live container reports 1.84.4 and is healthy.
- **Validation**: `npm test` 437 of 437 (was 436); new test confirmed failing against the old code. I did not read the live `.env` (project rule); the fix works whether or not `RMAB_URL` is still set there.
- **Monitors**: Uptime Kuma (CT104) has one monitor still on the retired Audiobookshelf subdomain (id 22 "audiobookshelf", active); that subdomain currently answers 302, so it is not alerting. Left unchanged (owner's call to pause or delete). `books` subdomain 302s to BookOrbit.
- **Next steps / Handover**: owner to Approve the two Maas requests in BookOrbit (#11, #12); decide on row #13 (re-file or close); decide on the Uptime Kuma ABS monitor; later remove the remaining ABS/RMAB code references and delete their data after about a month (early January); `lib/serviceRegistry.js` still lists the RMAB settings.

---

### Session 2026-12-06 — BookOrbit takes over audiobooks (v1.84.1 to v1.84.3, retire Audiobookshelf and ReadMeABook)

- **Goal**: Move audiobook library, requests and sign-in to BookOrbit and retire Audiobookshelf (ABS) and ReadMeABook (RMAB).
- **Releases**: v1.84.1 ASIN ownership check (search marks owned books available, sends refuse owned books, library check failure leaves the request pending). v1.84.2 grabbed edition read from BookOrbit's release title, never assumed from the request, with a "Standard grabbed, no full cast found" mismatch note in My Requests and the ready push (migration clears old guessed values). v1.84.3 loginLog `record()` resolves after the insert (fixed a flaky test).
- **Infrastructure (CT108, not in this repo)**: plex-sso gateway on its own subdomain as BookOrbit's only sign-in (OIDC provider `plex`, `OIDC_ALLOW_LOCAL_ISSUERS=true`, `DISABLE_LOCAL_AUTH=true`); the old books subdomain now 307-redirects to the BookOrbit subdomain (labels on the BookOrbit app, backup `docker-compose.yml.bak-20261205-redirect`); ABS (with the theme proxy) and RMAB stopped, not deleted; backups in CT108 `/root/backups/retire-20261205/`. Marquee's BookOrbit key is read and write with Request books only (no auto-approve), so each request needs Approve in BookOrbit.
- **Validation**: live end-to-end test with Project Hail Mary (search, request, approve, download, import, available in about 90 s; Marquee status followed after a sync). Two Sarah J. Maas requests re-filed in BookOrbit (#11, #12, pending approval); Marquee request DB backup `book-requests.sqlite.bak-20261205-refile`. `npm test` 436 of 436; 8 clean consecutive runs after the loginLog fix.
- **Next steps / Handover**: owner to Approve the two Maas requests in BookOrbit; row #13 (Dramatized Adaptation of Splintered Harmony) still points at RMAB and is stuck, ask whether to re-file or close; Marquee health card text still mentions ReadMeABook; Uptime Kuma or dashboard may alert on the old ABS subdomain; remove references and delete ABS/RMAB data after a month; owner not yet asked about auto-approve on the key.

---

### Session 2026-12-05 — v1.84.0 BookOrbit audiobook requests

- BookOrbit now handles Audible search, requests, progress and book-ready pushes when configured. Marquee retains family approval and ABB edition selection. Legacy ReadMeABook IDs keep syncing from ReadMeABook.
- Verified request contracts against the local BookOrbit 3.12.0 source. Covered both providers, SQLite migration and readiness with offline stubs. No live calls or deploy.

---

### Session 2026-12-05 — v1.83.1 Audiobook description entities

- Fixed decimal and hexadecimal HTML references in audiobook descriptions, including nonbreaking spaces.
- Added five regression tests. `npm test` passed all 421 tests after an intermittent login-log test failure.

---

### Session 2026-12-05 — v1.83.0 BookOrbit audiobook library

- Added opt-in BookOrbit reads for Recently Added, covers, Listen links, suggestions, edition matching, and service health. ReadMeABook still handles requests. Unsetting a required BookOrbit setting restores Audiobookshelf.
- Verified the API against the local compiled reference and exercised both backends with local tests. No live verification or deployment was performed.

---

### Session 2026-11-30 — v1.82.0 Your Year annual recap

- `6d73dee` + `ac942f3` released to `main` (owner: "fix names and release"). Off by default; owner enables it, previews any viewer, sends a test, then the announcement. Dates default Dec 15 to Jan 15. Audiobooks left out (the ABS key is an ordinary user).
- Verified: 406/406 tests, CI pass, container 1.82.0 healthy, no errors in logs, recap APIs 401 signed out, no recap cache while off. Before release, a read-only in-memory run on live Tautulli/Overseerr built 55 viewers in about 30 s; sample hours matched Tautulli.
- Not yet verified: real posters in story and share image, real announcement email, banner on the live Home page. Banner posters are smaller than the mockup.
- Mockup, briefs and build report: `~/Downloads/Marquee-Wrapped-Mockup/`. Preview with fake data: `NODE_ENV=development node tools/year-recap-preview.js`.
- Rollback: revert the two commits and push (previous release `01ed978`).

---

### Session 2026-11-20 — Non-root container; PR test copy retired

- `22567d6`: container now drops to the unprivileged `node` user (entrypoint chowns data, .env, kometa-config first, then su-exec). Live on `skyn3t`: `node server.js` runs as node, data/.env owned by 1000, healthy, Plex notifications connected. Rollback: revert the commit and push (files stay owned by 1000; root can still read them).
- Owner: retire the PR test copy. Deleted branch `pr` (origin and local; it held nothing `main` lacked), removed the `marquee-pr` container, deleted `docker-compose.pr.yml`, replaced the AGENTS.md section. LEFT for the owner: remove the Dockhand stack `marquee-pr`, and decide on the host folders `/mnt/docker/marquee-pr` and `/mnt/docker/marquee-pr-backups` (copies of production data, not deleted).

---

### Session 2026-10-24 — v1.80.0 Current space-saving trackers

- Added owner-only Scheduled Scripts progress cards for the scoped oversized-movie
  batch, Reality HEVC, and four-show Library HEVC. Completion, queued imports,
  pending searches, retry waits, review holds, exclusions and verified savings are
  separate; stale/missing reports are explicit. Historical movie totals are replaced
  while a search scope is active.
- Companion collector source lives in tools/scripts-agent/campaign-progress.mjs;
  installed alongside the live scripts agent with agent/catalog backups. Only
  aggregates leave the host. No campaign/media/schedule changes.
- Validation: 374 tests pass, including snapshot-bound completion, field allowlist,
  missing/stale reports, count partitions and escaped UI rendering. Browser access
  to the test-copy origin was declined; no visual inspection was performed.
- Release: package and footer What's new updated to 1.80.0. Test container verified
  at 1.80.0 with safe mode enabled; its scripts-agent client returned all three
  live aggregate summaries (78 movies, 453 Library episodes, 188 Reality episodes).
  Production deploy follows the tested pr-to-main fast-forward workflow.

---

### Session 2026-10-21 (later) — v1.79.0 PR test copy and safe mode

- **Goal**:
  - A `pr` branch that deploys a separate, safe test copy for checking changes before `main`.
- **Changes Completed**:
  - `lib/safeMode.js` + `server.js`: MARQUEE_SAFE_MODE=1 installs a guard on axios (default and
    every `axios.create` instance) and `fetch`: non-GET requests are refused except Plex PIN
    sign-in, the qBittorrent login and CLIProxyAPI `/v1/`; Tautulli `cmd`s other than
    get_*/status/pms_image_proxy and SABnzbd modes other than plain reads are refused; web
    push is a no-op; issueFixSweep, recapReminder and dbBackup do not start.
  - `docker-compose.pr.yml`: container `marquee-pr`, port 4101, no Traefik labels, own data,
    .env and kometa-out under MARQUEE_PR_DIR, MARQUEE_SAFE_MODE=1.
  - Branch `pr` created; AGENTS.md, TODO.md, .env.example updated.
- **Validation**:
  - `npm test`: 371 pass (6 new in test/safeMode.test.js). Compose rendered on the host as
    intended.
- **Next Steps / Handover**:
  - Done after this session: host folder `/mnt/docker/marquee-pr` and Dockhand stack
    `marquee-pr` exist; container `marquee-pr` on port 4101 logs "[safe mode] ON", has no
    Traefik labels and mounts only its own data/.env/kometa-out (Kuma and media read-only).
    Verified 2026-10-22. Push to `pr` to test, merge `pr` into `main` to ship.

---

### Session 2026-10-21 — Deploy from GitHub with Dockhand (v1.78.1)

- **Goal**:
  - Make a push to `main` the deploy, via a Dockhand Git stack, with no hand-run deploys.
- **Changes Completed**:
  - `docker-compose.yml`: data and `.env` mounts take absolute paths from `MARQUEE_DATA_DIR` /
    `MARQUEE_ENV_FILE` (Dockhand builds from its own checkout).
  - `lib/loadMediaStorage.js`: the gitignored NAS module is loaded only through this guarded
    loader (local file, then `MEDIA_STORAGE_MODULE`, else no NAS volumes). `lib/serviceHealth.js`
    required it directly, which crashed the first Git deploy; a test now forbids that.
  - `deploy.sh` / `rollback.sh`: emergency only, same compose project (`-p marquee`), image
    `marquee-marquee`; rollback still finds the old `skyn3t-marquee:vX` images.
  - Host: Dockhand Git stack `marquee` (repo `pixelwix/marquee`, `main`, every 5 min, build on
    deploy, compose variables stored in the stack). Container name stays `skyn3t`.
- **Validation**:
  - `npm test`: 365 pass. Clean GitHub build on the host loaded all 95 modules offline.
  - First cutover crashed (`Cannot find module './mediaStorage'`); old container restored
    within minutes. Second cutover after the fix: Dockhand deploy Succeeded, v1.78.1 healthy,
    0 restarts, NAS module loaded (7 volumes), data and mounts correct, site 200.
- **Next Steps / Handover**:
  - Remove the stopped `skyn3t-old` container once the owner is happy with 1.78.1.
  - Dockhand still lists the old empty Internal stack `skyn3t`: never deploy it; remove the
    record only, never its files.
  - After editing `lib/mediaStorage.js` on the Mac, copy it to the host's `data/local/`.

---

### Session 2026-10-21 — v1.78.0 Audiobooks service settings

- **Goal**:
  - Add unified Audiobooks service configuration and health check card to Admin Settings > Services.
- **Changes Completed**:
  - `lib/serviceRegistry.js`: registered `audiobooks` service with fields for Audiobookshelf (`ABS_URL`, `ABS_API_KEY`, `ABS_LIBRARY_ID`, `ABS_PUBLIC_URL`), ReadMeABook (`RMAB_URL`, `RMAB_API_TOKEN`), and AudioBook Bay bridge (`ABB_BRIDGE_URL`, `ABB_BRIDGE_TOKEN`).
  - `lib/serviceHealth.js`: implemented `checkAudiobooks` health check to test latency and connectivity of configured audiobook services in parallel.
  - `.env.example`: documented all audiobook environment variables.
  - `test/serviceRegistry.test.js`: added 5 tests verifying service registration, field masking for secrets, unconfigured handling, and validation errors.
  - Bumped version to `1.78.0` in `package.json`, `package-lock.json`, and `TODO.md`.
- **Validation**:
  - `test/serviceRegistry.test.js`: 5 passed.
  - Committed and pushed to GitHub `main` (`3cf9bd4`).
  - Deployed to `hosted:/mnt/docker/skyn3t` via `./deploy.sh`; container running `v1.78.0` (healthy).
- **Next Steps / Handover**:
  - Verify Audiobooks card live in Admin > Settings > Services and test credential updates when needed.

---

### Session 2026-10-20 (late night) — v1.77.0 Show grabbed audiobook edition

- **Goal**:
  - Show which audiobook edition was actually grabbed back to the requester in My Requests, Recently Added, and Admin pending requests.
  - Eliminate skipped tests by seeding the local test geo cache.
- **Changes Completed**:
  - `lib/bookRequests.js`: added `grabbed_edition` column to `book_requests` SQLite table; `detectGrabbedEdition` resolves grabbed edition via title tags (`[Dramatized Adaptation]`, `(Full-Cast Edition)`) or Audiobookshelf library matching; `toView` returns `grabbedEdition`; `listForUser` and `sync` populate and persist `grabbed_edition`. Push notifications include the edition when not present in the book title.
  - `public/app.js`: My Requests surfaces `· Full cast` or `· Standard` when available or downloading instead of `· Either edition`. Recently Added details modal shows "Full cast" alongside narrator and duration for produced audiobooks.
  - `public/admin.js`: Pending request rows display the requested edition when a family member requested Standard or Either edition.
  - `lib/absClient.js`: `mapItem` and `fetchLibrary` identify produced editions; added 5-minute memory cache for `fetchLibrary`.
  - `test/streamOrigins.test.js`: seeded `geo_cache` for `8.8.8.8` so both geolocation tests run offline without live Tautulli access.
  - Updated test baseline in `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` to `356 tests, 356 pass, 0 skipped, 0 fail`.
- **Validation**:
  - `npm test`: 356 tests, 356 pass, 0 skipped, 0 fail.
  - Deployed to host with `./deploy.sh`; container rebuilt and running `v1.77.0`.
- **Next Steps / Handover**:
  - Live test grabbed edition display when RMAB and Audiobookshelf upstream service recovers.

---

### Session 2026-10-20 (late) — v1.76.3 backup files kept out of the image

- **Changes Completed**:
  - `.env.bak*`, `*.bak-*`, `*.backup-*` added to `.dockerignore` and the `deploy.sh`
    rsync excludes; they had been synced to the host and copied into the image.
    Local backup files deleted; the host's copies moved out of the build folder.
- **Validation**:
  - `npm test` 351 pass; deployed; the container runs 1.76.3 with no backup files in `/app`.
- **Next Steps / Handover**:
  - Uncommitted per the batch rule (next commit around v1.86). Older rollback images still
    contain the old backups.

---

### Session 2026-10-20 — Audiobooks in Marquee (v1.70.0–v1.76.2)

- **Goal**:
  - Bring the family's audiobooks into Marquee: show them, request them, prefer full-cast editions.
- **Changes Completed**:
  - v1.70–1.71: Scheduled Scripts countdowns and polish.
  - v1.72: Books row in Recently Added (`lib/absClient.js`, `routes/audiobooks.js`; covers proxied).
  - v1.73: Book requests through ReadMeABook (`lib/rmabClient.js`, `lib/bookRequests.js`,
    `routes/books.js`): owner approval for family requests, stuck detection, status sync from the
    request list (the single-request endpoint 500s on finished requests).
  - v1.74: "Needs a manual pick" state.
  - v1.75: Edition toggle (Full cast / Standard / Either), sent to the indexer bridge's `/prefs`
    before the request (`lib/abbBridge.js`).
  - v1.76: Books "For You" (`lib/bookSuggestions.js`, `GET /api/books/suggestions`, rebuilt every
    6 h): series gaps / next books and more from top authors; full-cast preferred, split parts
    folded into one request, owned editions and UK/US title pairs skipped.
  - Batch committed and pushed as `db7801a`.
  - Added `AGENTS.md` (+ synced `CLAUDE.md`, `GEMINI.md`) and this log.
- **Validation**:
  - `npm test`: 353 tests, 351 pass, 2 skipped, 0 fail.
  - Deployed with `./deploy.sh`; Books row, requests, edition choice and For You checked live.
- **Next Steps / Handover**:
  - Confirm the full-cast rule on a fresh live request once the audiobook indexer is stable.
  - Optionally show which edition was actually grabbed back to the requester.
  - Next commit due around v1.86 (batched every ~10 versions).

---
