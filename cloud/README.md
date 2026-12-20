# Football Quiz cloud 0.9.0

A Cloudflare Worker that hosts published quiz packs and the public Quiz Arena. Clip Studio publishes to it; players open `/quiz/` on any phone.

| Piece | What it holds |
| --- | --- |
| Worker (`src/index.ts`) | The API, signed clip URLs and server-side scoring. Scoring reuses `quiz-arena/src/scoring.ts`, so online and local points match. |
| Static assets (`public/`, built) | Quiz Arena, copied from `quiz-arena/` by `npm run assets`. Assets and code go live together in one `wrangler deploy`. |
| D1 `fc26-preview` (shared) | Packs, versioned episodes, games, plays, finished rooms, per-question answer counts, player reports and the nightly question review (`migrations/`). The database is shared with other apps, so every quiz table starts with `quiz_`, wrangler logs the quiz's applied migration files in `quiz_d1_migrations`, and `quiz_schema_migrations` holds the quiz's schema version (now 4). Other apps keep their own tables and versions, so each app's schema changes and version bumps stay separate. |
| R2 `football-quiz-clips` | Clips, stored once as `clips/<sha256>.<ext>`. |
| Durable Object `Room` (`src/room.ts`) | One live party room: WebSockets to the shared screen and the phones, the rules from `quiz-arena/src/room.ts`, timers as alarms. SQLite-backed, which the free plan allows. A room is deleted 12 hours after it was created or finished. |

## Nightly question review

A Cron Trigger (`17 3 * * *`, 03:17 UTC) runs [src/review.ts](src/review.ts) over every published pack's live episode versions. For each question it stores the answer counts, the difficulty the answers suggest (the same rule as Clip Studio's calibration) and the reports in `quiz_question_reviews`. A question with at least 3 "the answer is wrong" reports is **pulled**: new solo games and party rooms leave it out, while games already running keep it (`quiz_games.pulled` freezes the list at game start). An episode always keeps one required question. Publishing a fixed episode makes a new version, which starts with a clean review. The rules live in [quiz-arena/src/review.ts](../quiz-arena/src/review.ts).

## API

| Route | Who | What |
| --- | --- | --- |
| `GET /quiz/version.json` | Quiz Arena update check | `{ui, api, build}`, never cached. |
| `GET /api/health` | Anyone | Versions and build. |
| `GET /quiz/packs.json` | Quiz Arena | Published packs. |
| `POST /api/games` | Player | Starts a game: questions without answers, options shuffled per game, signed redacted clip URLs. |
| `POST /api/games/:id/episodes/:eid/hint` | Player | `fiftyFifty`, `era`, `competition` or `extraSecond` (answers a signed URL of the episode's glimpse clip). Recorded by the server, so it always costs points. |
| `POST /api/games/:id/episodes/:eid/lock` | Player | Scores the answers, then returns the correct options, the reveal and the original clip URL. Locking again returns the same result. |
| `POST /api/games/:id/episodes/:eid/report` | Player | After lock-in, flags one question (`{questionId, reason}`, reason `wrong`, `unclear` or `easy`). One report per question and game; a new one replaces it. |
| `GET /media/clips/…?exp&sig` | Player | A signed clip (HMAC, 6 hours), with Range support. |
| `POST /api/rooms` | Host | Creates a room from a pack and rules (`{packId, rules}`); returns the code, the host token and the join link. Everyone in a room sees the same option order. |
| `GET /api/rooms/<code>/ws` | Host, players | The room's WebSocket. The first message says hello as host (with the token) or as a player (name, or the token to rejoin). The host then sends `start`, `pause`, `resume`, `close`, `next`, `finish` or `kick`; players send `hint`, `lock`, `sips` or, after a reveal, `report`. A report is stored in `quiz_question_reports` at once, one per question for each player in the room. |
| `GET /api/rooms/<code>/qr.svg` | Shared screen | QR code of the join link. |
| `GET /quiz/qr.svg` | Quiz Arena home | QR code of this site's `/quiz/` address (only that address). |
| `GET /api/rooms/recent` | Anyone | The last 20 finished rooms. |
| `HEAD/PUT /api/studio/clips/<sha256>.<ext>` | Clip Studio | Checks or uploads one clip (at most 80 MB). The hash is verified. |
| `GET /api/studio/packs/:id/stats` | Clip Studio | Answers and right answers per question of the published episode versions, for difficulty calibration, plus player reports per reason and the last nightly review (`review: {suggested, pulled, reviewedAt}`). |
| `POST /api/studio/review` | Clip Studio, tests | Runs the nightly question review now and returns `{packs, questions, pulled, reviewedAt}`. |
| `PUT /api/studio/packs/:id` | Clip Studio | Publishes a pack whose clips are uploaded. Only changed episodes get a new version; games keep the versions they started with. |

Studio routes need `Authorization: Bearer <STUDIO_TOKEN>`.

## First deployment

These steps are done once by the account owner:

1. **Database and bucket.** Both exist: the quiz uses the shared D1 database `fc26-preview` (id in `wrangler.jsonc`) and the R2 bucket `football-quiz-clips`. The deploy applies the quiz's migrations itself. A rename of the database to `football-apps-db` is planned; it changes only `database_name` here, and the matching config in the other apps that use it.
2. **Secrets, with one script.** Run `scripts/set-cloud-secrets.ps1` (Windows: `powershell -ExecutionPolicy Bypass -File scripts\set-cloud-secrets.ps1`) or `scripts/set-cloud-secrets.sh` (macOS). It needs the GitHub CLI signed in (`gh auth login`).
   - The first run creates `scripts/cloud-secrets.local.env` from [the template](../scripts/cloud-secrets.example.env) and stops. Fill in `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`; the file says where to find each in the Cloudflare dashboard. Git ignores it.
   - The next run checks the token with Cloudflare, sets the GitHub secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and, if the Worker isn't deployed yet, starts the Deploy cloud workflow.
   - Run it once more after that deploy. It sets the Worker secrets `STUDIO_TOKEN` and `MEDIA_SECRET` (random values it makes once and keeps in the file) and writes `quiz-packs/cloud.local.json` with the Worker's address and the studio token, so Clip Studio can publish after a restart. It ends by printing the live `/api/health`.
   - It is safe to run again: it reuses the saved values. Until the Worker secrets are set, publishing and clips answer with a plain "not set up" error.

The [Deploy cloud](../.github/workflows/deploy-cloud.yml) workflow runs on every push to `main` that touches `cloud/` or `quiz-arena/`, and can be started by hand. It skips with a notice until the GitHub secrets exist. It runs the tests, applies the quiz's migrations, deploys, then checks that the live `/quiz/version.json` serves this commit's UI version and build and that `/api/health` reports the expected quiz schema version. That last step is the deployment evidence; a green PR build is not. Set the repository variable `CLOUD_URL` if the Worker moves to a custom domain.

## Develop and test

```sh
npm ci
npm test                    # typecheck, build, Miniflare API tests
printf 'STUDIO_TOKEN=dev-token\nMEDIA_SECRET=dev\n' > .dev.vars
npx wrangler d1 migrations apply DB --local
npm run dev                 # http://127.0.0.1:8787/quiz/
node ../scripts/test-cloud.mjs   # publish the sample pack and play it on a phone viewport
node ../scripts/test-party.mjs   # a shared screen and four phones play the pack in a room
```

Set `WRANGLER_SEND_METRICS=false` where telemetry is blocked.

## Versions

The Worker API (`API_VERSION` in `src/index.ts`, `package.json`) is versioned separately from Quiz Arena, whose version and the commit SHA are baked into `src/generated/ui-version.ts` at build time. The quiz's database schema version is the newest migration number (`SCHEMA_VERSION` in `src/lib.ts`); each migration also inserts its row into `quiz_schema_migrations`. A new migration must use the `quiz_` prefix and bump both.
