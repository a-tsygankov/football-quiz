# Local setup and acceptance tests

Clip Studio editor 0.12.0, service 0.17.0 and Quiz Arena 0.14.0 run on `127.0.0.1:8765`. Check the [health endpoint](http://127.0.0.1:8765/health) before starting another service. The installed Windows app connects to this same address. A normal service shutdown ends the temporary media session, so download wanted MP4s and ZIPs first.

## Start or test

Install Python 3.10+. FFmpeg and ffprobe are optional: the editor renders MP4 and MOV files in the browser, and the service renderer, its integration tests and `scripts/test-scrub.mjs` need them. Run from the repository root. Both launchers prepare the virtual environment, install Clip Studio requirements, run its Python tests and start the loopback server unless the test-only flag is supplied.

| Platform | Start | Test only |
| --- | --- | --- |
| Windows PowerShell | `./scripts/local-test.ps1` | `./scripts/local-test.ps1 -TestOnly` |
| macOS or Linux | `bash scripts/local-test.sh` | `bash scripts/local-test.sh --test-only` |

Open the [editor](http://127.0.0.1:8765/) or [sample quiz](http://127.0.0.1:8765/quiz/). Keep the service loopback-only. For Quiz Arena logic, run `npm test` in `quiz-arena/`. For the browser checks, run `node scripts/test-quiz.mjs` and `node scripts/test-studio-quiz.mjs` with the service running. The studio check writes a temporary pack into `quiz-packs/` and deletes it. For the filter suite, use the project Python environment with pytest installed and run `python -m pytest -q tests` from `video-filters/`.

With Playwright and Chromium installed and the service running, run `node scripts/test-ui.mjs` and `node scripts/test-scrub.mjs` from the repository root. Set `CLIP_BASE_URL` to point them at a separate candidate service and `CLIP_BROWSER_CHANNEL` to select an installed browser such as `msedge`. The [CI workflow](.github/workflows/local-tests.yml) gives the dependency installation commands.

For the cloud Worker, run `npm ci && npm test` in `cloud/` (typecheck, build and API tests in Miniflare). For the end-to-end check, start a local Worker with `npm run dev` in `cloud/` (put `STUDIO_TOKEN=dev-token` and `MEDIA_SECRET=…` in `cloud/.dev.vars` and run `npx wrangler d1 migrations apply DB --local` once), then run `node scripts/test-cloud.mjs`. It publishes the sample pack with Clip Studio's publisher and plays it in an iPhone-sized browser. Then run `node scripts/test-party.mjs`: a shared screen and four phones play the whole pack in a party room, then one episode as two teams. Run `npx wrangler d1 migrations apply DB --local` again whenever `cloud/migrations/` gains a file.

## Start and stop in the background

`scripts/clip.ps1` (Windows PowerShell) and `scripts/clip.sh` (macOS or Linux) start Clip Studio without a terminal window to keep open, stop it, and do the same for the local cloud Worker. They skip the Python tests, so use the launchers above after pulling changes.

| Task | Windows PowerShell | macOS or Linux |
| --- | --- | --- |
| Start Clip Studio | `./scripts/clip.ps1 start` | `bash scripts/clip.sh start` |
| Start it and open the editor | `./scripts/clip.ps1 start -Open` | `bash scripts/clip.sh start --open` |
| Stop Clip Studio | `./scripts/clip.ps1 stop` | `bash scripts/clip.sh stop` |
| Restart after an update | `./scripts/clip.ps1 restart` | `bash scripts/clip.sh restart` |
| What is running | `./scripts/clip.ps1 status all` | `bash scripts/clip.sh status all` |
| Last log lines | `./scripts/clip.ps1 logs` | `bash scripts/clip.sh logs` |

Add `worker` to act on the local cloud Worker (`127.0.0.1:8787`) instead, or `all` for both, for example `./scripts/clip.ps1 start all`. Starting the Worker runs `npm ci` the first time, creates `cloud/.dev.vars` with `STUDIO_TOKEN=dev-token` and a random `MEDIA_SECRET` if it is missing, and applies local D1 migrations each time. If PowerShell blocks scripts, run `powershell -ExecutionPolicy Bypass -File scripts/clip.ps1 start`.

`start` does nothing if the service already answers, whichever launcher started it. It creates `.venv` if needed and reinstalls requirements only when `clip-studio/requirements.txt` changes. Output goes to `.run/studio.log` and `.run/worker.log` (git-ignored). `stop` asks the service to shut down through `POST /shutdown`, which removes the temporary media session as a normal shutdown does, so download exports first. It refuses while a render or import is running; add `-Force` / `--force` to stop anyway. The endpoint needs the `X-Clip-Studio: shutdown` header and rejects requests that carry an `Origin`, so a web page cannot stop the service. A service older than 0.12.0 is stopped by its process id instead.

## AI helper sign-in

The AI helper in **Quiz questions** uses Gemini by default. Copy `clip-studio/ai.example.env` to `clip-studio/ai.local.env` (git ignores it), put your key from [Google AI Studio](https://aistudio.google.com/apikey) after `GEMINI_API_KEY=`, and restart the service. `GEMINI_MODEL` picks another model (default `gemini-3.8-flash`). Environment variables of the same names win over the file.

To use Claude instead, set `AI_PROVIDER=claude` in that file. Claude is called from the local service, so this machine then needs a Claude Console credential (platform.claude.com, not claude.ai; usage is billed to the Console organization). The setup script installs Anthropic's `ant` CLI if it is missing and runs `ant auth login`, which opens a browser to sign in. Restart the service in a new terminal afterwards.

| Platform | Sign in | Use an API key instead |
| --- | --- | --- |
| Windows PowerShell | `powershell -ExecutionPolicy Bypass -File scripts/setup-ai-helper.ps1` | add `-ApiKey` |
| macOS or Linux | `bash scripts/setup-ai-helper.sh` | add `--api-key` |

On Windows there is no official installer, so the script downloads the latest release zip from [anthropic-cli releases](https://github.com/anthropics/anthropic-cli/releases), checks its SHA-256 checksum, and puts `ant.exe` in `%LOCALAPPDATA%\Programs\anthropic-cli` on your user PATH (`-Method Go` uses `go install` instead). On macOS it uses `brew install anthropics/tap/ant`, then Go, then the release archive (`--method brew|go|release` picks one). Apache Ant is also called `ant`: if it comes first on PATH, the script says so and keeps calling Anthropic's CLI by its full path. Add `-SkipLogin` / `--skip-login` to install only.

## Manual acceptance

1. **Import and cut.** Import an authorized local clip or a permitted YouTube video under five minutes. Mark two non-overlapping ranges. Check frame stepping and fine scrubbing against the picture, play one episode through its end, then trim a boundary and undo it.
2. **Check the workspace.** At the actual display scale, open the Episodes drawer. Check that the full picture, timeline and primary cutting controls fit without page scrolling.
3. **Export and inspect.** Expand Finish & export. Check original and lower dimensions after crop, including a portrait source. Export selected episodes individually and together. Check the MP4 dimensions and absence of audio with ffprobe. Open the ZIP and compare names and contents with the individual downloads. Changing the source or prefix starts a new numbering batch.
4. **Check reuse and appearance.** Repeat an identical export and check reuse. Render a second night-pitch range with captions enabled and verify the source scan is reused. Inspect grass, player outlines and caption masking on real footage. Moving faces and shirt numbers can remain visible.
5. **Windows and quiz.** Launch Clip Studio from Start, check the standalone window and confirm an editor update notice preserves an open cut. Play the Quiz Arena sample pack. Check that the redacted clip replays, that 50/50, the era hint and double or nothing change the potential points, and that locking shows the original clip and the score. Then check the final summary and Play again. Use a separate browser profile for offline or installation tests.

Render jobs are serialized. Project edits are held in the page, and the service keeps media and caches for the current session. Download exports before stopping the service and finish edits before reloading the page. The [journal](clip-studio/JOURNAL.md) records tested hardware, encoder compatibility, measurements and physical-device coverage.
