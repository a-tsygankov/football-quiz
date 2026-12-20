# Football Quiz cloud 0.3.1

A Cloudflare Worker that hosts published quiz packs and the public Quiz Arena. Clip Studio publishes to it; players open `/quiz/` on any phone.

| Piece | What it holds |
| --- | --- |
| Worker (`src/index.ts`) | The API, signed clip URLs and server-side scoring. Scoring reuses `quiz-arena/src/scoring.ts`, so online and local points match. |
| Static assets (`public/`, built) | Quiz Arena, copied from `quiz-arena/` by `npm run assets`. Assets and code go live together in one `wrangler deploy`. |
| D1 `fc26-preview` (shared) | Packs, versioned episodes, games, plays, finished rooms and per-question answer counts (`migrations/`). The database is shared with other apps, so every quiz table starts with `quiz_`, wrangler logs the quiz's applied migration files in `quiz_d1_migrations`, and `quiz_schema_migrations` holds the quiz's schema version (now 2). Other apps keep their own tables and versions, so each app's schema changes and version bumps stay separate. |
| R2 `football-quiz-clips` | Clips, stored once as `clips/<sha256>.<ext>`. |
| Durable Object `Room` (`src/room.ts`) | One live party room: WebSockets to the shared screen and the phones, the rules from `quiz-arena/src/room.ts`, timers as alarms. SQLite-backed, which the free plan allows. A room is deleted 12 hours after it was created or finished. |

## API

| Route | Who | What |
| --- | --- | --- |
| `GET /quiz/version.json` | Quiz Arena update check | `{ui, api, build}`, never cached. |
| `GET /api/health` | Anyone | Versions and build. |
| `GET /quiz/packs.json` | Quiz Arena | Published packs. |
| `POST /api/games` | Player | Starts a game: questions without answers, options shuffled per game, signed redacted clip URLs. |
| `POST /api/games/:id/episodes/:eid/hint` | Player | `fiftyFifty` or `era`. Recorded by the server, so it always costs points. |
| `POST /api/games/:id/episodes/:eid/lock` | Player | Scores the answers, then returns the correct options, the reveal and the original clip URL. Locking again returns the same result. |
| `GET /media/clips/…?exp&sig` | Player | A signed clip (HMAC, 6 hours), with Range support. |
| `POST /api/rooms` | Host | Creates a room from a pack and rules (`{packId, rules}`); returns the code, the host token and the join link. Everyone in a room sees the same option order. |
| `GET /api/rooms/<code>/ws` | Host, players | The room's WebSocket. The first message says hello as host (with the token) or as a player (name, or the token to rejoin). |
| `GET /api/rooms/<code>/qr.svg` | Shared screen | QR code of the join link. |
| `GET /api/rooms/recent` | Anyone | The last 20 finished rooms. |
| `HEAD/PUT /api/studio/clips/<sha256>.<ext>` | Clip Studio | Checks or uploads one clip (at most 80 MB). The hash is verified. |
| `GET /api/studio/packs/:id/stats` | Clip Studio | Answers and right answers per question of the published episode versions, for difficulty calibration. |
| `PUT /api/studio/packs/:id` | Clip Studio | Publishes a pack whose clips are uploaded. Only changed episodes get a new version; games keep the versions they started with. |

Studio routes need `Authorization: Bearer <STUDIO_TOKEN>`.

## First deployment

These steps are done once by the account owner:

1. **Database and bucket.** Both exist: the quiz uses the shared D1 database `fc26-preview` (id in `wrangler.jsonc`) and the R2 bucket `football-quiz-clips`. The deploy applies the quiz's migrations itself. A rename of the database to `football-apps-db` is planned; it changes only `database_name` here, and the matching config in the other apps that use it.
2. **GitHub secrets.** In the repository's Settings, Secrets and variables, Actions, add `CLOUDFLARE_API_TOKEN` (a token from the "Edit Cloudflare Workers" template, plus D1 edit) and `CLOUDFLARE_ACCOUNT_ID`.
3. **Worker secrets.** After the first deploy, set two random values:
   `npx wrangler secret put STUDIO_TOKEN` and `npx wrangler secret put MEDIA_SECRET`. Until then, publishing and clips answer with a plain "not set up" error.
4. **Clip Studio.** On the laptop, save `quiz-packs/cloud.local.json` as `{"url": "https://football-quiz.<subdomain>.workers.dev", "token": "<STUDIO_TOKEN>"}` and restart the service.

The [Deploy cloud](../.github/workflows/deploy-cloud.yml) workflow runs on every push to `main` that touches `cloud/` or `quiz-arena/`, and can be started by hand. It skips with a notice until step 2 is done. It runs the tests, applies the quiz's migrations, deploys, then checks that the live `/quiz/version.json` serves this commit's UI version and build and that `/api/health` reports the expected quiz schema version. That last step is the deployment evidence; a green PR build is not. Set the repository variable `CLOUD_URL` if the Worker moves to a custom domain.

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
