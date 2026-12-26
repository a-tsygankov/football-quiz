# Quiz Arena 0.5.0

Quiz Arena plays quiz packs solo in the browser. Each episode shows a redacted clip that can be replayed freely, a set of multiple-choice questions and hints. Locking the answers reveals the original clip, the correct answers and the points.

Open <http://127.0.0.1:8765/quiz/> while the Clip Studio service is running. The service lists the bundled sample pack and every pack in `quiz-packs/` at the repository root. Set `QUIZ_PACKS_DIR` to use another folder. A local pack with the same id as a sample replaces it. `quiz-packs/` is ignored by git, so footage stays on your computer.

The same app is also served by the cloud Worker (see [cloud/README.md](../cloud/README.md)). There, packs are listed with `"mode": "server"`: the browser gets questions without the answers, hints and lock-in go to `/api/games/…`, and the server scores with this same `scoring.ts`. Clip URLs are signed and expire after six hours; the original clip's URL is only sent after lock-in. Local packs keep scoring in the browser.

## Pass and play

Several players can share one device. On the home screen, type your name, then the other players under **Pass and play** (separated by commas), and pick a pack. For each episode every player takes a turn: the device asks to be passed on, the player watches the redacted clip and locks in, and nobody sees the answers until the last player has locked in. Then everyone sees the original clip, the answers, what each player picked and the points. Hints, double or nothing and streaks work per player. It works with local packs offline; with an online pack each player gets their own server-scored game.

## Party rooms

`/quiz/party` on the online version runs a party game. The host picks a published pack and a rule preset, then puts the page on a TV or laptop: it shows a QR code and a four-letter room code. Players join on their phones with their name. For each episode the shared screen plays the redacted clip and shows the questions; phones show the same questions (also with the clip, to rewatch) with 50/50, the era and competition hints and double or nothing. The reveal waits until every connected player has locked in, or the timer ends, or the host closes answers; then everyone sees the original clip, the right answers, how many picked each option, and the points. Players who arrive late can still join: during the game the shared screen keeps a smaller QR code and the room code in the corner. On the Quiz Arena home screen, **Play with friends** has a *Host a party room* button, a *Join room* box for a code, and (online only) a QR code that opens the quiz on another phone. The host can pause answering (the timer stands still and phones wait) and resume it. After the reveal, each phone can report a question, as in online solo games. A phone that drops or reloads rejoins with its seat and score, and so does anyone who types the name of an offline player.

| Preset | Rules (every number can be changed) |
| --- | --- |
| Classic | Standard points, hints allowed, no timer. |
| Blitz | 45 seconds per episode, a speed bonus of up to 20% of the episode's points, one hint per game. |
| Teams | Two to four teams (players are spread as they join). Each question goes to the team's majority vote, ties to whoever locked in first; or the captain, the first to join, decides. Everyone on a team shares its points; no speed bonus. |
| Sudden death | Get no question right in an episode and you are out; the game ends when one player is left. |
| Pub rules | The lowest score of each episode drinks a sip; a perfect episode hands out two. Needs an 18+ confirmation, or the soft-drink variant. A player can skip their sips for 100 points each. |

The rules live in `src/room.ts`, which the cloud's room Durable Object runs; the shared screen and phones are `src/party.ts`. Finished games appear under **Recent games**, and every answer counts towards per-question statistics for difficulty calibration. Calibration counts each player's own answer, also in team games.

## Rules

| Difficulty | Label | Points |
| --- | --- | --- |
| 1 | Easy | 100 |
| 2 | Fair | 200 |
| 3 | Hard | 300 |
| 4 | Expert | 500 |
| 5 | Legend | 800 |

- **50/50** removes two wrong options and halves that question's points.
- **Era hint** shows the decade. It costs 25% on year, team, winner and competition questions in that episode.
- **Competition hint** shows the competition and stage (for example "FIFA World Cup, Quarter-final"). It costs 25% on the team and winner questions in that episode, and is offered only when the episode has a competition fact and no question asks for the competition or stage.
- **Extra second** plays about one unredacted second near the end of the event (the pack's optional `media.glimpse` clip). It costs 40% on every question in that episode.
- **Double or nothing** doubles a right answer. A wrong answer loses the question's points.
- Wrong answers otherwise score zero. Optional questions can be skipped.
- **Report a question:** in online games, after the reveal, each question has a *Report this question* menu (the answer is wrong, the question is unclear, the clip gives it away). Reports reach the pack's author in Clip Studio. Party rooms have the same menu on the phones. Local packs don't show it.
- **Streak bonus:** each perfect episode in a row adds 10% of that episode's points, up to 50%.

## Making a pack

The easiest way is Clip Studio's **Quiz questions** panel. It renders both clips and writes `pack.json` for you (see [Writing quiz questions](../clip-studio/README.md#writing-quiz-questions)). Its **Preview as player** link opens `/quiz/?pack=<pack-id>&episode=<episode-id>`, which starts that saved local episode at once (leave out `episode` for the whole pack). To build a pack by hand, create a folder `quiz-packs/<pack-id>/` with a `pack.json` file and a `media/` folder. Export the redacted episode from Clip Studio and put it in `media/`. Export the same range again without filters as the original. Copy [the sample pack](packs/sample-classics/pack.json) as a starting point.

The format is defined in [src/pack.ts](src/pack.ts) and [schema/pack-v1.schema.json](schema/pack-v1.schema.json). Key rules:

- Ids are lowercase slugs. The pack id must match its folder name.
- Each episode has `media.redacted` and `media.original` paths inside the pack folder (optionally `media.poster` and `media.glimpse`, the extra-second clip), its facts, a one-line `reveal`, and at least one required question.
- Every fact says whether a person confirmed it: `"verified": true` or `false`. Packs play either way. Players from before Quiz Arena 0.27.0 refuse a pack with `false`.
- Each question has exactly four options and exactly one correct option. `source` records who wrote the option: `designer`, `studio` or `server`. `locked: true` keeps an option when options are regenerated later.

The player checks a pack when it opens and lists the first problems it finds.

## Installing and updates

Quiz Arena installs as its own app (scope `/quiz/`) from Chrome or Edge. Its service worker precaches only the player shell for this release. Packs, clips and `version.json` always come from the local service. On every start, on return to the tab and on reconnect, the player compares its bundled version with `/quiz/version.json`. It also asks the worker to check for an update. A different version, newer or rolled back, shows a banner with Reload and Dismiss. During a game, Reload asks once before ending it. The new release activates only after Reload, following the default update mechanism in the shared `pwa-reference` (a-tsygankov/tools).

The version lives in `src/version.ts`, `package.json`, `package-lock.json`, `quiz-worker.js` and `QUIZ_VERSION` in `clip-studio/app.py`. `clip-studio/test_quiz.py` fails if they differ. See [DESIGN.md](DESIGN.md) for the UI contract.

## Development

The player is written in TypeScript in `src/`. `src/authoring.ts` (question templates, rule-based wrong options, giveaway warnings, draft to episode), `src/distractors.ts` (catalog wrong options and difficulty hints, driven by `data/entities.json` and `rules/distractors.json`) and `src/studio/panel.ts` (Clip Studio's quiz panel) share the pack types. They are part of the editor release and are not loaded by the player. The compiled ES modules in `app/` are committed, so the Windows laptop needs only Python to play. After changing `src/`, run the following from `quiz-arena/`:

```
npm install
npm test        # compiles src/ to app/, then runs the schema and scoring tests
```

Commit `app/` with the source. CI fails when they differ. The browser test `scripts/test-quiz.mjs` plays the sample pack against a running service.

The bundled sample clips are placeholders. Its facts and options describe real matches. Each fact links to its source.
