# Clip Studio 0.11.0

Run the loopback-only service with Python 3.10+. FFmpeg is optional: Chrome, Edge and Safari import, filter and encode MP4 and MOV files in the browser (see [Rendering in the browser](#rendering-in-the-browser)). From the repository root on Windows, run `./scripts/local-test.ps1` to install dependencies, run the integration tests and serve the editor at <http://127.0.0.1:8765/>. Add `-TestOnly` to exit after testing. The editor and service report their versions at `/health`.

Import an authorized YouTube video up to five minutes long or open a local file. In the browser engine a local MP4 or MOV stays on the computer and is never uploaded; longer sources are cut at five minutes. The service renderer uploads files up to 250 MiB and creates a silent constant-frame-rate editing copy. With the video paused, use the frame buttons or Left/Right to step one frame and Shift+Left/Right to step about one second. Focus the page background for shortcuts. Center the fine slider to move within one second of the playhead. Range ends are exclusive.

Export up to 60 seconds of retained footage with crop, transitions and night-pitch, neutral or grayscale filtering. Moving faces and shirt numbers can remain visible. Selected parts can be downloaded as individual MP4s or packaged in a ZIP. A source or prefix change starts a fresh numbering batch. Identical renders and per-source caption detection are reused for the lifetime of the service. Download exports before restarting and finish edits before reloading.

On startup, reconnect and return to the tab the editor checks the service for an editor update. An update notice leaves the timeline and downloads open. The service worker keeps a copy of the editor itself, so the installed app opens and edits local MP4 and MOV files while the service is stopped. It never stores media, and YouTube import, quiz packs, the AI helper and publishing still need the service.

## Rendering in the browser

When the browser has WebCodecs and WebGL2 (current Chrome, Edge and Safari; Firefox 130 and later), everything between import and download happens in the page. The engine lives in [`browser/`](browser/):

- `mp4.js` reads MP4 and MOV containers, progressive or fragmented, with H.264, HEVC, VP9 or AV1 video. `decode.js` decodes with `VideoDecoder` and maps the timeline frame for frame. A variable-frame-rate download is resampled to a constant rate, so no FFmpeg normalization is needed.
- `gl.js` runs the picture on the GPU with WebGL2: crop, the night-pitch luma blur and tone curve, neutral uniforms, grayscale, masks, transitions and an area-averaging resize. Caption hiding fills each caption from its surroundings with a push-pull pyramid on a mip chain.
- `night.js` and `captions.js` port the notch tracking of `solarize.py` and the caption and title-card finder of `captions.py`. They run on small read-backs: a 256 × 144 frame for the grass level, and the caption and title zones at up to 540 lines for detection.
- `media.js` encodes H.264 with `VideoEncoder` and writes the MP4 with `mux.js` (moov first, so it streams). `zip.js` packs the batch ZIP.
- `preview.js` draws each player frame through the same filters into a canvas over the video, so the chosen filter shows while you scrub and play. The preview shows the full frame and the crop guide on top of it. It does not hide captions, because that needs a scan of the whole source; the export does. While a filter is shown, the editor's own play and scrub controls replace the video's native controls. The preview works for service sources too.

The status line under **Import** names the engine in use. Files the browser cannot read, such as WebM, AVI or MKV, still go to the service renderer, which needs FFmpeg. Add `?engine=service` to the editor address to use the service renderer for everything. Saving a quiz episode renders both clips in the browser and uploads them to the service, which only checks and stores them. The AI helper gets its four frames from the page.

The browser engine follows the service's rules for ranges, transitions, crop, resolution and masks, and its filters use the same curves and thresholds. Its pixels are close to the service's but not identical: browsers convert YUV to RGB with the source's colour matrix, the luma blur runs in floating point, and the H.264 encoder and its bitrate differ.

## Service renderer

FFmpeg tests NVENC by encoding real frames. A compatible GPU, driver **and FFmpeg build** are required. On the validation laptop FFmpeg 8.0 worked with NVIDIA driver 597.16. FFmpeg 9.1 required a newer driver and fell back to libx264. See [the journal](JOURNAL.md) for timings, runtime versions and limitations.

## Cutting episodes

Import footage, mark the start and end, then choose **Keep as episode**. The bottom timeline shows source thumbnails and frame-aligned ranges. Select a range to inspect it, drag its handles to trim, or focus a handle and use the arrow keys. **Zoom to episode** enlarges the selected range. The **Episodes** drawer lists kept ranges and can play each through its final frame. **Undo** restores the previous timeline edit.

Expand **Finish & export** for filters, crop, transitions, filename prefix, next MP4 index, selected episodes, and ZIP downloads. The resolution selector shows exact dimensions after crop. Original is the default. Lower presets preserve the aspect ratio to the nearest even pixel and apply to grouped and separate exports.

## Writing quiz questions

Select a kept episode on the timeline, then open **Quiz questions**.

1. **Pack.** Choose a pack or **New pack…** and give it a title. Packs are saved in `quiz-packs/<pack-id>/` at the repository root, or in `QUIZ_PACKS_DIR`.
2. **Episode.** Set a short id, the event type (goal, save, penalty, miss, red card or skill), a spoiler-free intro and the reveal line.
3. **Facts.** Fill in the facts the event type asks for, add a source link, and tick **Verified** once each one is checked. Unverified facts block saving.
4. **Questions.** **Build questions from facts** adds the template questions for every filled fact. It keeps the questions you already edited. The correct option always comes from the fact. Wrong options are suggested and labelled with the rules that picked them. Years follow the tournament cycle or neighbouring years, and scores sit near the real one. Players and teams come from the catalog: for example, the same position, playing that year, a teammate, or at most one player from the two teams in the match. A "Teams" question gets pairs in which every team appears twice, so counting names gives nothing away. **Lock** keeps an option, and anything you type yourself is never replaced. A name that is not in the catalog is looked up on Wikidata. **Find more on Wikidata** adds the player's teammates too. When the engine disagrees with the template's difficulty, a **Suggested difficulty** line explains why, and **Use it** applies it.
   - **Giveaways.** Players see every question at once. Below the problems list, **Possible giveaway** warns when the intro or another question gives an answer away. Examples: an intro naming the scorer (even by surname), "Who won?" listing both teams of "Which teams played?", or "1998 World Cup" as an option when the year is asked. These warnings never block saving.
   - **AI helper.** **Suggest facts and wording** sends four frames from the episode and the video title to Gemini (`gemini-3.8-flash`, the default) or Claude (`claude-opus-5-5`). It suggests facts, with its confidence and what it saw, plus an intro, a reveal line, clearer question wording, and the strongest wrong options. It may only choose those options from the catalog's candidates. Nothing changes until you choose **Use**, and facts it suggests stay unverified until you tick them. You can cancel a request. The helper runs in the local service and reads `clip-studio/ai.local.env` (copy `ai.example.env`): put the Gemini key after `GEMINI_API_KEY=`, or set `AI_PROVIDER=claude` and sign in once with `ant auth login` (or set `ANTHROPIC_API_KEY`). Restart the service after a change. For Claude, `scripts/setup-ai-helper.ps1` (Windows) and `scripts/setup-ai-helper.sh` (macOS) install the CLI and sign in for you; see [LOCAL-TEST.md](../LOCAL-TEST.md#ai-helper-sign-in).
5. **Masks.** Mask only what gives an answer away, such as a name caption. **Draw a mask** then drag on the picture. Each mask covers the whole episode by default. You can change its start and end in source seconds and link it to the question it protects. A masked area is filled with its own average colour. The player shows masks filled the same way, even with no filter. **Export** and **Export selected** apply each episode's masks too, so plain MP4 downloads match the redacted quiz clip. Up to 200 masks per export.
6. **Render and save episode** shows what is still missing until the episode is complete. It then renders the redacted clip with the current filter, crop, resolution and masks. It also renders the original clip with the same crop and resolution, no filter and no masks, plus two seconds either side. Both go into the pack's `media/` folder. Saving the same episode id again replaces it.

**Catalog and rules.** The seed catalog (`quiz-arena/data/entities.json`, about 150 players and 190 teams) ships with the repository. Wikidata lookups are cached in `quiz-packs/entities-cache.json`. The rules live in `quiz-arena/rules/distractors.json`: each rule has a weight, can be switched off, and can be required or capped. To change them for your machine only, copy the file to `quiz-packs/distractors.json`.

Drafts are kept in the browser for each source title and episode range, so a reload or an update does not lose them. `studio.json` next to `pack.json` records each episode's source range, render settings and masks. **Edit a saved episode** loads a saved episode back into the form. To check the result, **Preview as player** (next to the save button, once the episode is saved) opens Quiz Arena straight into that episode as players see it; **Preview pack as player** plays the whole saved pack. The preview plays the saved version, so save again after edits. Nothing in a preview is kept.

**Re-render a pack.** After a filter or caption fix, render a saved pack's clips again without retyping anything. Give the pack id and the video the episodes were cut from (YouTube URL or file); questions, options, answers and details stay as they are, and each episode uses the range, crop, filter, resolution and masks stored in `studio.json`. With several sources, episodes are matched by source title. The service renders with FFmpeg. Publish again afterwards to update the online copy.

```
./scripts/rerender-pack.ps1 top-5-football-goals -Source https://www.youtube.com/watch?v=Fk1YTBFFftM
bash scripts/rerender-pack.sh top-5-football-goals --source https://www.youtube.com/watch?v=Fk1YTBFFftM
```

**Publish pack to the cloud** sends the selected pack to the Football Quiz Worker, so it can be played online. Saved packs live in `quiz-packs/` and survive restarts: to publish one later, open **Quiz questions** without importing footage, pick the pack and press Publish. Clips are stored once under their SHA-256, so publishing again uploads only clips that changed, and the pack goes up last. Episodes that did not change keep their version; changed ones get a new version, and games already running keep the version they started with. Set the cloud address and studio token once, either as `QUIZ_CLOUD_URL` and `QUIZ_CLOUD_TOKEN` in the environment or in `quiz-packs/cloud.local.json` as `{"url": "https://…", "token": "…"}` (git ignores `*.local.*`), then restart the service. The token never reaches the browser. See [cloud/README.md](../cloud/README.md).

**Calibrated difficulty.** Once a pack is published, each question in **Quiz questions** shows how often it was played online and how many got it right, solo and in party rooms. After 8 answers it suggests the difficulty that fits (85% or more right is Easy, under 25% is Legend); **Use it** applies it, and publishing again makes it a new episode version, whose counts start fresh. Player reports from online games show under the question too, for example "2 players say the answer is wrong". When 3 players say the answer is wrong, the nightly review pulls the question from online play and the panel says so; fix it and publish again to put the new version back into play.

## Windows 11 app

With the service running, open <http://127.0.0.1:8765/> in Chrome or Edge. Choose **Install app** in the editor when available, or use the browser’s install command. The installed app can open in its own window from Start. The Python service must be running for editing and rendering. On an offline launch the app shows recovery instructions. Finish edits and download exports before a reload or a normal service shutdown.

On the configured Windows 11 laptop, Clip Studio is installed in the regular Chrome profile. Reopen it from **Start → Chrome Apps → Clip Studio** or the **Clip Studio** desktop shortcut. A fresh app window starts with an empty timeline. An existing browser editing session stays in its original tab. For service startup and troubleshooting, use the [local setup guide](../LOCAL-TEST.md).
