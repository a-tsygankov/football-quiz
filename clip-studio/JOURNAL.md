# Journal
2026-12-18: Initialized repository; recovered experiment descriptions but not original Python source. Added local Flask editor, approximate HSV neutralization, crop/trim, mute and H.264 export. No runtime test or real-video benchmark performed yet. Known limitations: synchronous jobs, approximate crop preview for letterboxed media, no moving text masking, no filter preview before export, YouTube access not verified, dependency versions unpinned. Next: synthetic integration test, real clip comparison with original D, optimize using direct FFmpeg pipe, add cancellation/progress and precise preview geometry. Never expose prototype to public network.

2026-12-18: Multi-cut prototype adds retained source ranges, removal of arbitrary middle intervals, per-join hard cut/dissolve/dip-black/wipe and duration, estimated output length, bounded two-stream frame processing. Unit tests authored but not run in repo environment. Run python -m unittest test_edit -v; test authorized video import, export duration, transitions and precise crop geometry. No live transition playback; rendered output is authoritative. Chronological order only, maximum 20 segments and 60 seconds retained. Existing filter remains reconstructed.

2026-12-19: Service and editor 0.3.1. Added the night-pitch filter as the default (night.py wraps video-filters/solarize.py and captions.py): captions hidden on the full frame, notch follows the grass per shot and resets at seeks, tone curve applied after crop. Same pipeline as `solarize.py input/chapters output --pivot auto --hide-captions`, which produced output/01-modern-attacking-brilliance.mp4. Verified in a Linux container (Python 3.13, FFmpeg): `python -m unittest discover -v` 8 tests OK, video-filters `pytest -q tests` 42 passed. Not yet compared frame-by-frame with the CLI output on the real compilation.

## Separate exports — 0.3.1
Tick retained parts, enter a filename prefix, then export selected as one file or individually. Downloads accumulate until page reload; output IDs remain independent until server shutdown. Skipped parts break transitions (hard cut); adjacent selected parts preserve configured transitions in grouped export. Individual files keep their full selected range without transition overlap. Existing crop and filter settings are captured at the start of each batch. Browser downloads are not automatic. Test independent file IDs and durations with the integration suite. Local restart requires saving temporary media first. Actual Windows restart and UI verification outstanding.

## Responsive feedback (editor 0.3.2, service 0.3.1, quiz 0.1.1)
URL and permission validation, inline errors, upload and yt-dlp download progress, actual frame counts, indeterminate scanning and encoding, sticky operation panel, selection feedback, responsive layout and quiz scoring feedback. Browser CI simulates downloader failure without network dependency. Real YouTube availability remains unverified; no cancellation or persistent project storage yet. Windows service stopped per owner; restart only after merge and pull. Progress entries are ephemeral and bounded. Existing exports must be downloaded before stopping the server.

## Clip Studio 0.4.0 · precise editing and exports
Title-derived normalized prefix; named MP4 attachments `prefix -- 01.mp4`, ZIP `prefix -- 01.zip` with identical entry names. Numbering resets on new source or changed prefix; ZIP includes completed clips in current numbering batch, earlier downloads remain visible. CFR normalized source, frame-step and ±1-second controls, recenterable ±1-second scrub, Left/Right and Shift+Left/Right outside form controls. Desktop sticky preview and primary controls; import panel collapses on success. Rendering cache uses immutable session source identity/stat, rounded frame ranges, joins, pixel crop, filter/caption options and encoder/version. Caption scan cached per source. Raw BGR frames piped to FFmpeg, no MJPEG intermediate, GPU H.264 NVENC smoke probe with CPU fallback, bounded OpenCV and CPU encoder threads. One render at a time to avoid oversubscription; filtering and encoding overlap through the OS pipe. Cache and ZIPs are temporary, not persistent. GPU/CPU performance and frame accuracy on the owner's Windows system not measured; actual YouTube import not exercised. Browser and integration regression tests added. No changes to Quiz Arena.

## 2026-12-19 · service 0.4.1 and editor 0.4.1

Validated on Windows, i9-13900H (20 logical CPUs), RTX 2000 Ada Generation Laptop GPU, driver 597.16, Python 3.12.11, OpenCV 5.1.0, FFmpeg 8.0 essentials. Source baseline f192377 (PR #8). The archived comparison build 4054c80 identifies itself as editor 0.3.2 / service 0.3.1. No project-format change.

- Imported Blender’s public [Sintel trailer](https://www.youtube.com/watch?v=HOfdboHvshg) through the real URL endpoint: 1,253 frames, 24 fps, title-derived prefix. The full 888-second movie exceeded the limit. Imported the local Messi clip through the browser: 459 frames, 30 fps.
- Fixed a one-frame playhead/mark error after native seeking into the second half of a frame. The browser regression decodes a unique luminance per frame, checks keyboard and fine slider output against pixels, and verifies source resets. The existing mobile suite checks edited prefixes and errors.
- Maximized Edge at 1920×1200 physical, 125% scaling, 1528×828 CSS viewport. Before the fix the last range action ended at y=911. Afterward the video was 313 CSS pixels high, the action ended at y=742 and the timeline summary at y=796, all at scroll position zero.
- Two night-pitch exports of the real local clip with captions on took 1.802 s and 1.030 s, one caption scan total. Repeating the first took 0.007 s, returned the same ID and left scan/encode call counts at 1/2. Both MP4s in `messi-solo-goal -- 01.zip` matched the rendered bytes. Fixed cleanup of streamed ZIP files after download.
- Fixed the 128×128 NVENC probe: the actual encoder rejected those dimensions despite supporting 320×240. FFmpeg 8.0 also passed H.264 QSV and Media Foundation smoke encodes, AMF failed. The service selects NVENC or libx264. Sampled `nvidia-smi` every 100 ms during the benchmark: up to 14% encoder utilization and two simultaneous encoder sessions during the parallel trial. FFmpeg 9.1 required NVENC API 13.1; this driver provides 13.0.
- Added a local install manifest and network-only editor-version check. The worker handles only editor navigation when the service is unavailable. An update displays a notice and never reloads a live edit.

### Performance

Three wall-clock trials per cell, medians below. The same normalized 464×848, 30 fps Messi clip (SHA-256 c1e9c59968db481bddc2c909207c6341612ae8b079b272ebc0276764d1a1330f) supplied the first 120 frames. Night pitch, no crop, captions disabled to isolate rendering, no transitions. Encoder process startup and final MP4 write included. x264 veryfast CRF 23, NVENC p4 VBR CQ 23. Quality settings are native to each encoder; visual quality parity was not benchmarked.

| Workload | Median seconds | Frames/s |
| --- | ---: | ---: |
| 0.3.2 editor-era export API, original MJPEG intermediate + x264 | 1.197 | 100 |
| 0.4.1 export API, cold render cache, NVENC | 0.887 | 135 |
| Night render, x264, 1 / 4 / 8 OpenCV and encoder threads | 0.933 / 0.840 / 0.874 | 129 / 143 / 137 |
| Night render, NVENC, 1 / 4 / 8 OpenCV threads | 0.940 / 0.873 / 0.898 | 128 / 137 / 134 |
| Encoder only, raw YUV420 input, x264 1 / 4 / 8 threads | 0.497 / 0.253 / 0.198 | 241 / 474 / 606 |
| Encoder only, same raw input, NVENC | 0.251 | 478 |
| Two disjoint 120-frame clips, serial / concurrent NVENC | 1.787 / 1.129 | 134 / 213 |

The matched export took 26% less time. Two concurrent renders improved aggregate throughput 58% on this short fixture. The parallel trial directly invoked two independent renderers with caption scanning off. Production still serializes jobs to coalesce duplicates and protect shared caches. These timings do not establish performance on large landscape sources or multiple caption scans.

Local checks: `python -m unittest discover -v` in clip-studio, `python -m pytest -q tests` in video-filters, plus scripts/test-ui.mjs and scripts/test-scrub.mjs against loopback. No physical iOS or standalone installation test. See the linked release PR for CI and the main build.

## 0.5.0 · episode workspace and Windows app

Service and editor independently advance to 0.5.0. The project format and Quiz Arena are unchanged. New imports start with an empty episode list. A source filmstrip, frame-aligned range handles, zoom, undo and bounded episode playback share a bottom timeline. Finish & export holds transitions, crop, filters, names, indices and output resolution. Both encoder paths use the chosen output geometry; the render cache distinguishes resolutions. The Windows install action uses the existing loopback-only manifest and update-safe worker.

Validated against the existing 1920×1080 football source (125.86 s, 30000/1001 fps) on a 1920×1200 Windows display at 125% scale. Maximized Chrome reported a 1536×770 CSS viewport. With three episodes and the drawer open, the visible picture measured 956×538 CSS pixels and the cutting controls fit at zero scroll. Episode 02 stopped at its boundary. The combined 14-second export at the 720 preset contained 420 H.264 frames at 1280×720. Chrome reported zero installability errors in an isolated Windows profile. Installed, verified standalone display, tested offline launch/reconnect and removed the test installation. Coverage includes actual encoded dimensions, upscaling rejection, filmstrip caching, cuts, trim/undo, desktop/mobile layout, selection, names and cached exports.

### Release and regular-profile installation

Merged the episode workspace at `5f60af77ae5da6b9bf3cc637e536d06e5ac38ed8`. The release passed 13 Clip Studio tests, 42 video-filter tests and both browser suites. The local restart returned HTTP 200 and reported editor/service 0.5.0 and Quiz Arena 0.1.1. All six previous session media files, including three downloadable exports, matched their SHA-256 hashes at the original URLs after the explicit handoff. [Release PR](https://github.com/a-tsygankov/football-quiz/pull/10) · [PR checks](https://github.com/a-tsygankov/football-quiz/actions/runs/50562784684) · [Main checks](https://github.com/a-tsygankov/football-quiz/actions/runs/50562917714)

After the isolated-profile tests, installed Clip Studio in the laptop’s regular Chrome profile. Chrome confirmed installation with Start and desktop shortcuts, then opened version 0.5.0 in a standalone window. The previous match editing tab remained open.

## Service 0.5.1 · captions on new compilation templates

Captions in FIFA's 2026 "Best Goals" video (125.9 s) stayed visible with "Hide burned-in captions" on. The detector only accepted captions starting at 9.5–11.5% of the frame width, the 1974–2014 compilation's margin; the 2026 captions start at about 15.5%. `video-filters/captions.py` now groups steady white text by its left edge and keeps a run when it starts at the old margin or when its edge recurs in another run, so each compilation's margin is learned from the clip. The caption zone now starts at 4% of the width. Service 0.5.1 so earlier renders are not reused; restart the service to load it.

## Quiz Arena 0.2.0, service 0.6.0 (pack format 1)
Quiz Arena now plays packs: a redacted clip, four-option questions with difficulty points, 50/50, an era hint, double or nothing and a streak bonus, then a reveal of the original clip. The player is TypeScript (`quiz-arena/src`). Compiled `app/` is committed so the laptop needs no Node. Pack format 1 is defined in `src/pack.ts` and `schema/pack-v1.schema.json`. The service lists the bundled sample pack and `quiz-packs/` (or `QUIZ_PACKS_DIR`) and serves pack files, using range requests for clips. The PWA follows the tools repo's default update mechanism. Verified in a Linux container (Node 22, Python 3.13, FFmpeg 6.1, Chromium 158):
- `npm test` in quiz-arena: 24 passed.
- `python -m unittest discover` in clip-studio: 18 OK.
- `node scripts/test-quiz.mjs`, `test-ui.mjs` and `test-scrub.mjs` all passed.

Sample clips are generated placeholders. Not yet checked: iOS Safari, the installed Windows app, and the first real pack built from Clip Studio exports.

## Editor 0.6.0, service 0.7.0: quiz authoring
The **Quiz questions** panel turns the active episode into a pack episode. You enter facts with sources and a verified tick, build template questions, and add the correct option from the fact plus three wrong ones. Years (tournament cycle or neighbouring years), winners and scores get suggested wrong options with rule ids. Optional masks (percent of the source frame, source-time range, linked question) are filled with their own mean colour. `POST /quiz/studio/episodes` checks the pack with jsonschema and the semantic checks before rendering anything. It then renders the redacted clip (filter, crop, masks) and the original (no filter, plus or minus 2 s) and writes `pack.json` and `studio.json` atomically into `quiz-packs/<id>/`. Drafts persist in localStorage for each source and range. Verified in a Linux container (Node 22, Python 3.13, FFmpeg 6.1, Chromium 158):
- `npm test`: 33 passed.
- `python -m unittest discover`: 20 OK.
- `test-studio-quiz.mjs`, `test-quiz.mjs`, `test-ui.mjs` and `test-scrub.mjs` all passed.

Not yet checked: authoring a real 10-episode pack on the Windows laptop (the phase 2 target is under an hour) and the installed editor window.

## Editor 0.7.0, service 0.8.0: smart wrong options and AI helper
Phase 3 of the game plan.
- **Catalog engine.** `quiz-arena/src/distractors.ts` ranks wrong options for player and team questions from a seed catalog of 154 players and 193 teams (`data/entities.json`) and an editable rules file (`rules/distractors.json`, overridable in `quiz-packs/distractors.json`). Player rules: same position (required for goalkeepers), same era (required), match team (at most one), teammate, nationality and fame. Team rules: same kind (required), country or confederation, and fame. "A v B" questions get balanced pairs (A v X, Y v B, Y v X). A winner question uses the engine only when the episode also asks for the teams.
- **Wikidata.** `POST /quiz/studio/catalog/lookup` caches the player or team in `quiz-packs/entities-cache.json`, and with expand, their teammates through SPARQL. The User-Agent names only the tool.
- **Giveaway warnings** (`leakWarnings` in authoring.ts) and a difficulty hint.
- **AI helper.** `POST /quiz/studio/ai/suggest` sends four 768 px JPEG frames and the title to `claude-opus-5-5` through the official Python SDK. It uses adaptive thinking at medium effort, structured JSON output and server-side fallbacks (`fallbacks: "default"`). The service drops unknown fact kinds, wording for questions that weren't asked, and any pick outside the candidate pool or equal to the answer. Missing credentials return 503 with sign-in steps. Failures and refusals return 502 and can be retried.

Verified in a Linux container (Node 22, Python 3.13, FFmpeg 6.1, Chromium):
- `npm test`: 45 passed (12 new).
- `python -m unittest discover`: 30 OK. The 10 new tests use recorded Wikidata response shapes and a fake Claude client.
- `test-studio-quiz.mjs` (suggestions, a lookup failure, giveaways, and the AI cancel/review/use flow with a faked service answer), `test-quiz.mjs`, `test-ui.mjs` and `test-scrub.mjs` all passed.

Live Wikidata check, after Wikidata was allowed in the container:
- Dennis Bergkamp parsed as FW, Netherlands, 1969, active 1986-2006, fame 5, with stints Ajax, Netherlands, Inter Milan and Arsenal.
- Arsenal parsed as a club with fame 5.
- The Arsenal 1995-2006 teammates query returned Henry, van Persie, Fàbregas, Vieira, Lehmann and others, with positions.

The check led to these fixes:
- Club names are shortened ("Arsenal F.C." to "Arsenal", "AFC Ajax" to "Ajax").
- Youth and B sides are skipped.
- Wikidata's newer men's national team class is recognised.
- Fame thresholds were recalibrated (Bergkamp has 77 language editions).
- English and Scottish clubs, which Wikidata places in the United Kingdom, still count as the same country.
- Search fetches at most two items.
- 429 responses and errors reported in a 200 body get a short Retry-After wait and a plain message.

The container's shared IP was rate-limited often, so the national-team lookup was only confirmed from the live search results plus a fixture.

Not yet verified: a live Claude call, because there are no credentials here, and the panel on the Windows laptop.

## Cloud 0.1.0, Quiz Arena 0.3.0, editor 0.8.0, service 0.9.0: publish and play online
Phase 4 of the game plan.
- **Worker** (`cloud/`, TypeScript): D1 for packs, versioned episodes, games, plays and answer counts; R2 for content-addressed clips; HMAC-signed clip URLs with a 6-hour expiry; studio routes behind a bearer token. The server keeps answers until lock-in, records hints so they always cost points, and scores with the same `scoring.ts` as local play. Options are shuffled per game.
- **Quiz Arena 0.3.0** plays local packs in the browser as before and cloud packs (`mode: "server"`) through the API.
- **Publish pack to the cloud** in Clip Studio (`clip-studio/publish.py`, `POST /quiz/studio/packs/<id>/publish`): uploads only clips the cloud lacks, then the pack. The token stays in the local service.

Verified in a Linux container (Node 22, Python 3.13, Chromium, wrangler 4.176, Miniflare 4):
- `cloud`: `npm test` passed, 6 API tests.
- `quiz-arena`: `npm test` passed, 46 tests. `python -m unittest discover` passed, 35 tests (3 new, with a fake cloud).
- `test-cloud.mjs` against `wrangler dev --local`: the sample pack was published (5 episodes, 10 clips) and played on an iPhone 13 viewport, scoring 825 and 250 like local play.
- `test-quiz.mjs`, `test-studio-quiz.mjs` (now also checks the publish button's setup message), `test-ui.mjs` and `test-scrub.mjs` passed.

Not yet verified: a real Cloudflare deployment. It needs a free D1 slot, GitHub secrets and Worker secrets (see `cloud/README.md`).

## Cloud 0.2.0, Quiz Arena 0.4.0, service 0.10.0: party rooms
Phase 5 of the game plan, first part.
- **Rules engine** (`quiz-arena/src/room.ts`): lobby, rounds, wait for every connected player or the timer, a reveal for everyone at once, rejoin by token or by an offline player's name, kick, host closes answers early. Presets Classic, Blitz (timer, speed bonus, one hint), Sudden death and Pub rules (18+ or soft drinks, the lowest score drinks, perfect hands out, skipping costs points); every number is editable.
- **Room Durable Object** (`cloud/src/room.ts`): WebSocket hibernation, alarms for timers and a 12-hour expiry, signed clip URLs per round (the original only after the reveal), results history (`room_results`, migration 0002) and per-question answer counts.
- **Party page** (`/quiz/party`): set-up with presets and recent games, the shared screen with QR and room code, and the phone controller. The update and install code moved to `src/shell.ts`, which also fixes a false "new version" banner on a first visit (the first service worker install claimed the page).

Verified in a Linux container: `quiz-arena` `npm test` 55 passed (9 new room tests); `cloud` `npm test` 7 passed (a two-player room over real WebSockets in Miniflare); `test-party.mjs` against `wrangler dev --local`: one shared screen and four iPhone-sized phones played all 5 episodes without the shared screen reloading, with a phone reloading mid-episode and rejoining; `test-cloud.mjs`, `test-quiz.mjs`, `test-studio-quiz.mjs`, `test-ui.mjs`, `test-scrub.mjs` and the Python tests passed.

Still to do in phase 5: the Teams preset and showing calibrated difficulty to designers in Clip Studio.

## Cloud 0.3.0, Quiz Arena 0.5.0, editor 0.9.0, service 0.11.0: teams and calibration
Phase 5, second part.
- **Teams preset** (`room.ts`): 2-4 teams, filled as players join. A team's answer to each question is the majority vote (a tie goes to whoever locked in first) or the captain's. A hint counts if someone backing the chosen option used it, and double or nothing counts if most backers asked for it. Members share the team's points, and teams get no speed bonus. Sudden death and Pub rules work per team.
- **Calibration:** `calibratedDifficulty` in `scoring.ts` (8 answers minimum, then 85/65/45/25% bands). The Worker serves `GET /api/studio/packs/:id/stats` for the published versions. The service proxies it at `/quiz/studio/packs/<id>/stats`, and the Quiz questions panel shows "Played N times online, X% right" with a suggested difficulty.

Verified in a Linux container:
- `quiz-arena` `npm test`: 59 passed (3 team tests and 1 calibration test new).
- `cloud` `npm test`: 8 passed (stats route).
- Python: 36 OK (stats through a fake cloud).
- `test-party.mjs` (now also one episode as two teams with majority votes) and the other browser scripts passed.

Not checked in a browser: the calibration line in the panel, because the studio browser test has no cloud behind it.

## Cloud 0.3.1: shared database
Andrey chose to share the existing D1 database `fc26-preview` (to be renamed `football-apps-db`) instead of creating a new one.
- That database already holds the fc26 app's tables, including `games`, `d1_migrations` (with its own `0001_init.sql`) and `schema_migrations`. So every quiz table is now prefixed `quiz_`, wrangler logs the quiz's files in `quiz_d1_migrations` (`migrations_table`), and `quiz_schema_migrations` holds the quiz's schema version (2).
- `/api/health` reports `schema.expected` and `schema.applied`, and the deploy workflow fails if they differ.
- Wrangler commands use the binding (`migrations apply DB`), so the rename only touches `database_name`.

Verified: `cloud` `npm test` passed, 8 tests (new: the health schema check). A local database was seeded with an fc26-style `games` table and a `d1_migrations` log that already listed `0001_init.sql`. On it, both quiz migrations applied, the fc26 row was untouched and each app kept its own log. Then `test-cloud.mjs` and `test-party.mjs` passed on that database.

## Cloud secrets script (no version bump: scripts and docs only)
scripts/set-cloud-secrets.ps1 (Windows) and .sh (macOS) read scripts/cloud-secrets.local.env (copied from cloud-secrets.example.env on first run, git-ignored). They verify the Cloudflare token, set the GitHub secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID with gh, start Deploy cloud when the Worker doesn't exist yet, and on the next run set the Worker secrets STUDIO_TOKEN and MEDIA_SECRET through the Cloudflare API (random, made once, kept in the file), write quiz-packs/cloud.local.json and print the live /api/health. Tested in a Linux container against a fake Cloudflare API and a fake gh: bash, and PowerShell 7.4 for the .ps1. Not yet run with real Cloudflare or GitHub, nor on Windows PowerShell 5.1.
2026-12-20: First real deploy (Deploy cloud run 50618660981, started by the script): migrations 0001 and 0002 applied to fc26-preview; live https://football-quiz.atsyg-feedme.workers.dev serves ui 0.5.0, api 0.3.1, build 50b1c837a7f6, schema 2/2. The script then stopped at the Worker secret step because Cloudflare answers 201 Created; both scripts now accept any 2xx there.

## Service 0.12.0: start and stop scripts
- `scripts/clip.ps1` and `scripts/clip.sh`: `start`, `stop`, `restart`, `status` and `logs` for Clip Studio (`studio`, the default), the local cloud Worker (`worker`) or both (`all`). Services run in the background with logs in `.run/`.
- Service: `/health` also reports `pid`; `POST /shutdown` (header `X-Clip-Studio: shutdown`, no `Origin`, 409 while the render lock is held unless `?force=1`) cleans up the temporary workspace and exits.

Verified in a Linux container (bash and PowerShell 7.5 on Linux): start, start again (already running), status, logs, restart, stop and stop again, for the service, the Worker and both; the Worker's wrangler, node and workerd processes all ended; the temporary workspace was removed; a 0.11.0 service was stopped by process id. Python: `test_shutdown.py` 6 tests. CI runs both scripts on Ubuntu. Not run on Windows PowerShell 5.1 or macOS; the Windows-only branches (hidden window, `taskkill /T`, `Get-NetTCPConnection`) are untested.

## Service 0.12.1: captions on FIFA's 2026 video hidden whole and unreadable
Checked on FIFA's "Best Goals | FIFA World Cup 2026" (125.9 s, 1920x1080): of its 10 captions, the one at 102-107 s (Julian Alvarez) came out as 5 fragments with an unhidden gap at 103.6-104.7 s. White-shirted players standing still left of the caption left a few steady strokes there, and the caption's left edge jumped to them. The edge is now where the first 2% of the steady strokes ends, so a few stray strokes cannot move it: 10 events, the gap is hidden. On close-ups the fill, cut in the exact shape of the letters, could still be read against the moving footage (e.g. "Lopes" at 120 s); the steady mask is now dilated 14 px at 1080p instead of 6, which merges each line into one smooth bar.

Verified: `video-filters/tests/test_captions.py` 12 tests (3 new, all failing on the old code). On the 2026 video, bright white pixels in the caption box before/after hiding: 24281/80 at 3 s, 26558/0 at 28 s, 22717/98 at 104 s, 25878/0 at 117 s; what is left is white kit and pitch lines, no readable text.

## Service 0.13.0, Quiz Arena 0.5.1: Gemini is the default AI helper
ai_helper.py has two providers. Gemini (default) calls generateContent on generativelanguage.googleapis.com with the key in the x-goog-api-key header, the four frames as inline JPEGs, and the same JSON schema via responseMimeType/responseJsonSchema; default model gemini-3.8-flash. Claude stays available with AI_PROVIDER=claude. Settings come from git-ignored clip-studio/ai.local.env (template ai.example.env), with environment variables winning. /quiz/studio/ai now reports provider and label, and the panel names the provider. Unit tests use a fake Gemini endpoint (no real key in CI); the full request body was sent to the live API with a fake key and passed its payload validation (only the key was refused); not yet run with a real key.

## Service 0.13.1: publishing gets past Cloudflare
Andrey's first real publish failed with 403 on HEAD /api/studio/clips/<hash>.mp4. The Worker never answers 403 there: Cloudflare's edge blocked Python's default User-Agent (Python-urllib) with "error code: 1010". Checked from his PC against football-quiz.atsyg-feedme.workers.dev: Python-urllib UA got 403 1010, "ClipStudio/0.13 (...)" reached the Worker (401 without a token). publish.py now sends its own User-Agent, and a 403 that isn't the Worker's JSON says Cloudflare blocked the request. test_publish's fake cloud blocks the Python UA the same way.

## Quiz Arena 0.5.2: publish a saved pack without footage
After a restart Andrey could not publish an already saved pack: the Publish button only rendered with footage imported and an episode selected. The Quiz questions panel now shows the pack picker and Publish with no footage (summary reads "Import footage, or publish a saved pack"). test-studio-quiz opens a fresh editor page, picks the saved pack and publishes it.

## Editor 0.10.0, service 0.14.0, Quiz Arena 0.5.3: rendering in the browser, no FFmpeg
Quiz Arena 0.5.3 carries the studio panel changes this release needs: the AI helper sends frames from the page for browser-only sources, and the panel hands each episode's masks to the editor for the live preview and for exports.

The editor now imports, filters, encodes and zips MP4 and MOV files in the browser (`clip-studio/browser/`): WebCodecs decodes and encodes H.264, WebGL2 runs crop, night pitch (luma blur and tone curve with the notch following the grass), neutral uniforms, grayscale, masks, transitions, resize and the caption fill (push-pull on a mip chain), and plain JavaScript demuxes MP4 (progressive and fragmented), writes fast-start MP4 and stored ZIPs. Local files are never uploaded. YouTube downloads skip FFmpeg (`/import?raw=1` prefers one H.264 MP4 stream) and open in the browser. Quiz saves render both clips in the browser and upload them; the service checks them first (`check: true`) and then only stores them. The AI helper gets its frames from the page. FFmpeg is now optional: the service renderer stays for other containers, older browsers and `?engine=service`. The editor's service worker keeps the editor shell, so the installed app edits local files while the service is stopped.

Verified on macOS (Apple M4 Max) with no FFmpeg installed:
- Python `unittest`: 50 OK, 8 skipped (the FFmpeg integration tests). New `test_browser.py`: engine module allowlist, `ffmpeg` in `/health`, no-FFmpeg errors, `check`, uploaded clips saved and non-MP4 rejected, AI frames, editor version sources.
- `node --test clip-studio/test/*.test.mjs`: 10 passed. The tone curve matches `solarize.curve_lut` at three pivots; MP4 mux and demux round-trip; ZIP CRC; edit plan and resolution rules; caption detection and hiding masks; the fast morphology equals a naive top-hat.
- `scripts/test-browser-render.mjs` passed in Playwright's headless shell (SwiftShader) and in Chrome 159 (Metal). The test clip is encoded in the page. Checked: frame-accurate grayscale export (frame patches), night look with the blue tint, a caption visible without hiding and filled with hiding, crop 10% with 144p (172 × 144), a dissolve (30 + 30 - 10 frames), neutral uniforms, a mask's flat mean colour and end time, the browser ZIP, and the quiz save upload (check, then two MP4 parts). No request reached `/import`, `/export`, `/archive` or `/filmstrip`.
- `test-ui.mjs`, `test-quiz.mjs` passed against the FFmpeg-less service. With a temporary FFmpeg 9.0 on PATH (no ffprobe), `test-studio-quiz.mjs` passed with `?engine=service`, and `test-scrub.mjs` passed up to its ffprobe check; CI runs both with FFmpeg.
- Offline: after one visit, the editor reloads from the service worker with the network off and the browser engine ready.
- Speed on a synthetic 1920 × 1080, 25 fps, 20 s clip in Chrome on the M4 Max GPU: open 67 ms; caption scan of all 500 frames 1.5 s; 10 s night pitch with caption hiding at 1080p 1.1 s after the scan, at 720p 0.8 s. In SwiftShader (no GPU) the same render takes 28 s.

Firefox 162.0.1 checked by hand: works. In CI the `browser` job runs `test-browser-render` in Linux headless Chrome, so H.264 encoding and WebGL2 work there.

Not checked: Safari, Windows (NVIDIA or Intel GPUs), and real broadcast footage side by side with the service renderer. Pixels are close to the service's but not identical: browser YUV to RGB conversion, a floating-point luma blur and a different H.264 encoder and bitrate.

## Editor 0.11.0 and service 0.15.0 · title cards, one-off captions, pack re-render

Redacted clips of "Top 5 Football Goals!" (YouTube Fk1YTBFFftM, 640 × 480, 25 fps) still showed the big centred title cards ("Nr. 5 / Roberto Carlos") and, in one episode, the broadcaster's own "Clarence Seedorf / Real Madrid" lower third. Measured on the real video: six cards, two centred light-grey lines (grey 231-234, saturation 15-19) between 29% and 56% of the height, no outline, fading in and out over about 0.6 s around a steady part of about 0.5 s, with the footage moving behind. Hiding now also covers:

- Title cards, in a middle zone (5-95% wide, 10-74% high, 41 px top-hat at 1080p). A frame's steady strokes hold a card when they contain at least 6 letter-sized pieces (3.5-16% of the height) of even height (0.6-1.6 times their median), most of them on 1-3 rows, in a block at most 35% of the height tall, at least 20% of the width wide, whose left and right margins differ by at most 8% of the width. Frames with overlapping boxes form a run of at least 15 frames; the mask is every stroke seen steady inside the box. Hidden from 0.7 s before to 0.7 s after the steady part: the letters dilated 24 px at 1080p while steady, the whole box during the fades, since a card can move with a wipe.
- One-off captions in the bottom zone (now down to 97% of the height) when their mask is text-like: many letter-sized pieces holding most of the strokes. Candidates now need 0.15% of the frame in steady strokes (was 0.25%), since "Real Madrid" at 480p is about 0.18%. The name line above it is pale gold, not white, so a one-off caption is filled as a box reaching 2.5 times its height above it and 60% of its width further right.

A first version (centred strokes, text-like run mask) missed Van Basten's card, because still ad boards before it joined its run, and missed the Seedorf lower third; it also found 5 false cards in this video and 7 in FIFA's 2026 "Best Goals" (crowds, ad boards, pitch lines over the whole zone). Measured with the version above:

- "Top 5 Football Goals!": 6 title events (0.64-1.56, 2.80-4.00, 9.72-10.88, 29.96-31.08, 37.40-38.56, 42.48-43.52 s) and the Seedorf lower third (36.80-38.40 s), nothing else. Light pixels (grey > 180, saturation < 60) in the cards' text box before → after, at fade-in + 0.1 s / middle / fade-out - 0.1 s: intro 0→0 / 7747→0 / 0→0; Nr. 5 349→0 / 9035→78 / 250→0; Nr. 4 2992→373 / 11395→804 / 4733→408; Nr. 3 4537→80 / 10324→180 / 4318→0; Nr. 2 348→0 / 9974→0 / 1095→0; Nr. 1 2542→9 / 14829→5429 / 5701→22; during the wipes at 29.70 s 4540→16 and 42.10 s 2542→9. The lower third: 434→0 at 37.5 s. What is left is white kit, ad boards and crowd; no letters can be read.
- FIFA's 2026 "Best Goals": the same 10 captions and no title events. One more caption event, FIFA's one-line "REFEREE VIEW" badge (20.15-22.09 s, bottom left): with the lower candidate threshold its left edge falls on the 1974 margin. It is text, not footage, so it is hidden too.
- The in-browser engine finds the same events on both videos (decoded by ffmpeg at analysis scale, 640 × 480 and 960 × 540).

Both the service (`video-filters/captions.py`) and the in-browser engine (`browser/captions.js`) changed. `rerender_pack.py`, with `scripts/rerender-pack.ps1` and `.sh`, re-renders a saved pack from its source and `studio.json` settings through the running service and leaves pack content alone.

## Quiz Arena 0.6.0, cloud 0.4.0: competition hint
The plan's hint table had a Competition hint (shows league or tournament, 25% of every team question) that was never built. episodeCompetition() returns "competition, stage" when the episode has a competition fact and no competition or stage question. Scoring takes episode hints as {era, competition} (a plain boolean still means era). Solo local and cloud games, the Worker (hints stored in quiz_plays.hints), and party rooms (team hints count when any member used them) all support it. Party phones now also show the hint text they unlocked (era and competition) instead of only "hint used". Tests: scoring, pack, room and worker tests cover it.

## Quiz Arena 0.7.0, cloud 0.5.0: players report questions
The plan asked for a way for players to flag a bad question. In online games, after the reveal, each question has a *Report this question* menu with three reasons: the answer is wrong, the question is unclear, the clip gives it away. `POST /api/games/:id/episodes/:eid/report` accepts it only after lock-in and keeps one report per question and game (a new one replaces it). Migration 0003 adds `quiz_question_reports` and schema version 3. The studio stats route returns report counts per reason, and the Quiz questions panel shows them under each question ("Reported: 2 players say the answer is wrong"). Local packs have no report menu, since there is no author to tell. Party rooms don't have it yet. Tests: the worker test covers refusal before lock-in, bad reasons, replacement and the stats counts.

## Quiz Arena 0.8.0: Preview as player
The plan's Clip Studio section asked for a way to see an episode as a player before publishing. Quiz Arena now opens `/quiz/?pack=<id>&episode=<id>` straight into that saved local episode (or the whole pack without `episode`), with a "Preview" note and the player name "Preview". Cloud packs are never previewed this way. The Quiz questions panel shows **Preview as player** for a saved episode, **Preview pack as player** next to the pack picker, and the save message links to the preview. Tests: test-studio-quiz opens the preview from the panel; test-quiz checks the direct link, an unknown episode and an unknown pack.

## Quiz Arena 0.9.0, cloud 0.6.0: party rooms get pause and question reports
The plan's room flow says the host can skip, pause or kick; skip (close answers) and kick existed, pause did not. The host screen now has Pause and Resume while answering: phones show that the game is paused and cannot lock in or use hints, the reveal does not fire, and a timer gets the paused time back on resume. Closing answers works while paused. After each reveal, phones have the same *Report this question* menu as solo online games; the room stores the report in `quiz_question_reports` straight away (game id `room-<code>-<player>`), so Clip Studio's counts include party games. No schema change. Tests: room tests for pause, resume, close while paused and reports; the worker party test pauses, checks a refused lock, resumes and reports; test-party pauses from the host screen and reports from a phone.

## Quiz Arena 0.10.0: pass and play
The plan's multiplayer table lists pass-and-play: one device, players in turns, nothing to join, works offline. The home screen has a **Pass and play** field for more player names. Each episode hands the device from player to player ("Pass the device to Ben"); answers and points stay hidden until everyone has locked in, then a group reveal shows the original clip, each question's answer, every player's pick and points, and the standings. The final screen ranks everyone and can replay with the same players. Each player has their own game, so online packs are scored by the server per player. The home screen no longer says party rooms come later; it links to them. Test: test-quiz plays the sample pack with two players and checks that nothing is revealed between turns.

## Quiz Arena 0.11.0, cloud 0.7.0: nightly question review
The plan asked for a nightly job that proposes a new difficulty when the correct rate drifts, and said reported questions are pulled from rotation. A Cron Trigger (03:17 UTC) now reviews every live episode version: answer counts, the suggested difficulty and report counts go into `quiz_question_reviews` (migration 0004, schema 4). Three "the answer is wrong" reports pull a question: new games and rooms skip it, running games keep it (`quiz_games.pulled` is frozen at game start), and an episode keeps at least one required question. Republishing a fixed episode makes a new version, back in play. `POST /api/studio/review` runs the review on demand. The rules are pure functions in `quiz-arena/src/review.ts`. The Quiz questions panel shows when a question is pulled. Tests: review unit tests (suggestion, pulling, the keep-one rule) and a worker test that pulls a question, checks new and running games, republishes and runs the Cron handler.

## Quiz Arena 0.12.0, cloud 0.8.0, service 0.16.0: extra-second hint
The last hint in the plan's table: "Extra second plays one unredacted second, 40% of the whole episode". Pack format 1 gains an optional `media.glimpse` clip. When Clip Studio saves an episode and FFmpeg is installed, the service cuts the last second of the event from the original clip (either renderer); without FFmpeg the hint is simply not offered. Publishing uploads the glimpse with the other clips. Solo games (local and online), pass and play and party rooms offer **Extra second** when the episode has one: online the server records the hint and returns a signed URL, and in rooms only the phone that used it receives the clip. Scoring takes 40% off every question of that episode. The sample pack's first episode has a glimpse. Tests: scoring, pack, room and worker tests; test_quiz checks the cut clip (25 frames, unredacted); test-quiz plays it in a preview; test-party has one phone use it.

## Quiz Arena 0.13.0, editor 0.12.0, service 0.17.0: better AI wrong options
The AI helper used to get bare candidate names for player and team questions only, and picked from them without knowing the other questions. Now the instructions and answer shapes live in `quiz-arena/rules/ai-helper.json` (shared with the online studio), with a guide to what makes a wrong option believable: same era and setting, similar fame, the answer's writing style, variety, and no option that the other questions on screen rule out. Each candidate comes with what the catalog knows (position, nationality, career years, teams, fame, matched rules), the AI sees every question's current options, and years, scores, competitions, stages and venues are open pools seeded with the rule suggestions. Answers are checked in the service: never the answer or a repeat, four-digit years up to this year, scores in the answer's style, minutes up to 130. Each question has **Ask AI for wrong options** (`POST /quiz/studio/ai/options`, text only): up to five ranked options with reasons, plus concerns about current options. Options outside the catalog are marked "AI idea, not in the catalog". Not run against a live model in this change; tests fake the provider answers. Tests: `python -m unittest discover` in clip-studio (61 pass), `npm test` in quiz-arena, `scripts/test-studio-quiz.mjs`, `scripts/test-quiz.mjs`, `scripts/test-ui.mjs`.

## Quiz Arena 0.14.0, cloud 0.9.0: QR joining everywhere a game can be joined
Andrey asked for QR codes to join a game. Party rooms already showed one, but only in the lobby and only after finding the party page. Now the host screen keeps a smaller QR code and the room code beside the questions and the reveal, so late players can join (rooms already accepted them). The Quiz Arena home screen's **Play with friends** section has a *Host a party room* button, a *Join room* box for a four-letter code, and on the online version a QR code (`GET /quiz/qr.svg`, which only encodes the site's own `/quiz/` address) that opens the quiz on another phone. Tests: worker test for the site QR, test-party checks the in-game QR on the host screen, test-quiz checks the code box and that the share QR is hidden on the local service.

## Editor 0.13.0, service 0.18.0, Quiz Arena 0.15.0, cloud 0.10.0: Clip Studio online
Andrey asked for an online Clip Studio built on anapsix's in-browser renderer (PR 28), with question writing and publishing. The Worker now serves the editor at `/studio/` (copied by `cloud/scripts/copy-player.mjs`, marked `data-host="cloud"`, its own manifest scope) and answers the local service's `/quiz/studio/*` API itself, so the editor and quiz panel run unchanged. Editor paths are relative, so the same files work at `/` and `/studio/`; the service worker caches the shell next to itself. Sign-in exchanges the studio token for an HttpOnly, SameSite=Strict session cookie (HMAC keyed by the token, 30 days), and changes need a matching Origin. Saving renders three clips in the browser (redacted, original, extra second), uploads each under its SHA-256 unless already stored, then records the episode in a D1 draft pack (migration 0005, schema 5). Publishing a draft reuses the Worker's publish. The catalog, Wikidata lookups (`src/wikidata.ts`, a port of `catalog.py`) and the Gemini helper (`src/ai.ts`, same spec and checks as `ai_helper.py`) run in the Worker. Locally, the browser-rendered extra second is now uploaded too, so it exists without FFmpeg. `set-cloud-secrets` also sets `GEMINI_API_KEY` when present. Tests: `cloud/test/studio.test.mjs` (sign-in, forged and expired sessions, Origin checks, catalog and a faked Wikidata, Gemini via a faked API, drafts, publishing, extending a locally published pack), `scripts/test-studio-online.mjs` against `wrangler dev` (sign in, render and upload three clips, no re-upload, publish, sign out), `test-browser-render` (glimpse upload). Not checked: the deployed Worker, a real Gemini key, Safari.

## Editor 0.14.0, service 0.19.0, cloud 0.11.0: YouTube links from the phone
Andrey asked for the phone's Clip Studio to start from a YouTube link. A browser cannot read YouTube's video files and yt-dlp does not run in a Worker, so the computer that already imports links does it: the online studio queues the link in D1 (migration 0006, schema 6), the local service polls the Worker with the studio token (`links.py`, outgoing requests only, so it stays on loopback), downloads one H.264 file under 90 MB, reports progress and uploads it to R2 under `sources/`. The page follows it without blocking the editor, survives a reload, opens the video by itself when nothing is being edited, and says when the computer is not connected. The link is reduced to its video id in the Worker and checked again before yt-dlp sees it. Tests: `cloud/test/studio.test.mjs`, `clip-studio/test_links.py`, and an iPhone-size run in `scripts/test-studio-online.mjs` with the script standing in for the computer. Not checked: a real YouTube download through this path, the deployed Worker, Safari on an iPhone.

## Editor 0.15.0, Quiz Arena 0.16.0, cloud 0.12.0: sign in with a code
Andrey could not get the studio token onto a phone while away from the computer. The sign-in form now also offers a code: the phone shows eight characters for 10 minutes, `approve_login.py` on the computer approves them with the token kept there, and the phone's page picks up its session by itself (migration 0007, schema 7). The code is not a credential: the session goes only to the browser holding the secret it was given with the code, which the server stores as a hash. Codes are single use, and at most 50 wait at once because anyone can ask for one. Tests: `cloud/test/studio.test.mjs` and the iPhone-size run in `scripts/test-studio-online.mjs`, which approves with the real script. Not checked: Safari on an iPhone.

## Editor 0.16.0: the phone kept showing the old video
Andrey imported a link on the iPhone while another video was open and still saw the old one. The link had arrived; the page waited for **Open video** inside the scrolling import section, easy to miss. A new link now opens by itself unless episodes were kept from the current video; then the question shows in its own bar above the folds. A different link can be imported while one is waiting. A second cause from reading the code: the filter preview's canvas kept the last source's frame until the new one delivered a frame, which Safari on iPhone does only after play or seek. The canvas now hides until the current source is drawn, and opening a video seeks to its first frame. `scripts/test-studio-online.mjs` holds back the first-frame events as Safari does and compares the picture. Not checked: a real iPhone.

## Editor 0.17.0, service 0.20.0: videos up to 15 minutes, and the real reason when an import fails
Andrey's link (9:22, best version 257 MB) failed with "Video unavailable, exceeds limits, or could not be downloaded". The limit is now 15 minutes, for links and files. The service picks the best MP4 under the size limit (200 MB locally, 90 MB for the phone) instead of giving up on the best one, and a refused video says why, with its length. The browser engine no longer spreads every sample time into one `Math.max` call, which could exceed a browser's argument limit on long videos. The caption scan still reads the whole source once before the first render, so that render takes longer for long videos.

## Editor 0.18.0, Quiz Arena 0.17.0: trims and reloads keep the work
First step of the UI refactoring in `UI-REFACTORING-HANDOFF.md`. A quiz draft was stored under the video title and the exact range, so trimming an episode by one frame showed an empty form, and a reload lost the list of kept episodes. Each kept clip now has an id that survives trimming, splitting (the first piece keeps it) and undo, and its draft and masks are stored under that id. Drafts from older editors, and drafts of clips that were deleted, are found by their range. The clip list, crop, filter, caption hiding and resolution are kept in localStorage for the last 30 videos, matched by title and length, and come back when the same video is opened again; Undo removes them. After a reload the Import panel names the video to open, because a page cannot reopen a local file by itself. When the 60-draft limit is reached, empty drafts go first. Tests: `scripts/test-scrub.mjs` (reload, restore, undo) and `scripts/test-studio-quiz.mjs` (trim, undo, reload, older drafts). Not checked: Safari on an iPhone.

## Editor 0.19.0, Quiz Arena 0.18.0: workflow tabs and the cutting workspace
Second step of `UI-REFACTORING-HANDOFF.md`. The three folding panels became four tabs, and opening Quiz questions no longer squeezes the picture: at 1440 × 900 it is 702 × 395 instead of 384 × 216. The filters moved from the export panel to the sidebar under the clip list, with a preview-only switch. New: 0.1 s steps rounded to whole frames (the button's tooltip gives the real step), the marked range's length or problem, Remove range as a visible button. Undo and Center moved to the timeline header to make room. Clip Studio says clip; Quiz Arena and packs keep episode, and so do messages from the service and the Worker. Tests: `scripts/test-ui.mjs` (tabs by keyboard, hiding the row, the preview switch), `scripts/test-scrub.mjs` (0.1 s steps, range length), and the other browser tests through the tabs. Not checked: Safari on an iPhone.

## Editor 0.20.0, service 0.21.0, Quiz Arena 0.19.0: question and answer together in one workspace
Third step of `UI-REFACTORING-HANDOFF.md`. Quiz questions now shows the question clip and the answer video together. The answer plays today's reveal range (the clip plus 2 s each side, unfiltered, with the crop) in its own player with its own steps and scrub (`answer.js`, a new file the service serves). The two sit one above the other beside the form: side by side they would have left the form a strip at the bottom. The question preview says when the filter preview is off or unavailable, and that captions are hidden only in the saved clip. **New question** adds a question for any fact, including venue, minute, stage and date, which had no template. AI answer suggestions can be regenerated and are marked outdated when a fact or the wording changes. Tests: authoring unit tests, `scripts/test-studio-quiz.mjs` (answer controls move only the answer, enlarge, new question, outdated suggestions). Not checked: two videos at once in Safari on an iPhone. The deploy check now also waits for `/studio/` to serve the new editor: twice it asked a moment too early and failed a deploy that had worked.

## Editor 0.21.0, service 0.22.0, Quiz Arena 0.20.0, cloud 0.13.0: the answer from another part of the video
Fourth step of `UI-REFACTORING-HANDOFF.md`. A quiz clip can now show another part of the same video at the reveal, for example a replay from a better angle. The choice sits in the clip's draft, goes along with the save request as `answer: {start, end}`, and is kept in `studio.json` or the online draft. Packs did not change: `media.original` is still one file, so older packs and players are unaffected, and an episode without a choice keeps the clip with 2 s either side. Two places assumed that the original starts 2 s before the clip: the extra-second hint was cut from it, and `rerender_pack.py` would have put the default range back. The hint now comes from the source when the answer does not show the clip's last second, and the script passes the choice on. Players see "Answer video" instead of "Original footage". Tests: authoring, service, script and Worker unit tests, plus `test-studio-quiz.mjs` and `test-studio-online.mjs` through to the saved video files.
