# Clip Studio 0.6.0

Run the loopback-only service with Python 3.10+, FFmpeg and ffprobe on PATH. From the repository root on Windows, run `./scripts/local-test.ps1` to install dependencies, run the integration tests and serve the editor at <http://127.0.0.1:8765/>. Add `-TestOnly` to exit after testing. The editor and service report their versions at `/health`.

Import an authorized YouTube video up to five minutes long or upload a local file (250 MiB maximum). Imports create a silent constant-frame-rate editing copy. With the video paused, use the frame buttons or Left/Right to step one frame and Shift+Left/Right to step about one second. Focus the page background for shortcuts. Center the fine slider to move within one second of the playhead. Range ends are exclusive.

Export up to 60 seconds of retained footage with crop, transitions and night-pitch, neutral or grayscale filtering. Moving faces and shirt numbers can remain visible. Selected parts can be downloaded as individual MP4s or packaged in a ZIP. A source or prefix change starts a fresh numbering batch. Identical renders and per-source caption detection are reused for the lifetime of the service. Download exports before restarting and finish edits before reloading.

The installable editor requires the local service for media. On startup, reconnect and return to the tab it checks the service for an editor update. An update notice leaves the timeline and downloads open. The service worker provides an offline startup message and stores no media.

FFmpeg tests NVENC by encoding real frames. A compatible GPU, driver **and FFmpeg build** are required. On the validation laptop FFmpeg 8.0 worked with NVIDIA driver 597.16. FFmpeg 9.1 required a newer driver and fell back to libx264. See [the journal](JOURNAL.md) for timings, runtime versions and limitations.

## Cutting episodes

Import footage, mark the start and end, then choose **Keep as episode**. The bottom timeline shows source thumbnails and frame-aligned ranges. Select a range to inspect it, drag its handles to trim, or focus a handle and use the arrow keys. **Zoom to episode** enlarges the selected range. The **Episodes** drawer lists kept ranges and can play each through its final frame. **Undo** restores the previous timeline edit.

Expand **Finish & export** for filters, crop, transitions, filename prefix, next MP4 index, selected episodes, and ZIP downloads. The resolution selector shows exact dimensions after crop. Original is the default. Lower presets preserve the aspect ratio to the nearest even pixel and apply to grouped and separate exports.

## Writing quiz questions

Select a kept episode on the timeline, then open **Quiz questions**.

1. **Pack.** Choose a pack or **New pack…** and give it a title. Packs are saved in `quiz-packs/<pack-id>/` at the repository root, or in `QUIZ_PACKS_DIR`.
2. **Episode.** Set a short id, the event type (goal, save, penalty, miss, red card or skill), a spoiler-free intro and the reveal line.
3. **Facts.** Fill in the facts the event type asks for, add a source link, and tick **Verified** once each one is checked. Unverified facts block saving.
4. **Questions.** **Build questions from facts** adds the template questions for every filled fact. It keeps the questions you already edited. The correct option always comes from the fact. Years, winners and scores get suggested wrong options, labelled with the rule that made them. Players and teams need your own wrong options for now. **Lock** marks an option that later automatic suggestions must keep.
5. **Masks.** Mask only what gives an answer away, such as a name caption. **Draw a mask** then drag on the picture. Each mask covers the whole episode by default. You can change its start and end in source seconds and link it to the question it protects. A masked area is filled with its own average colour.
6. **Render and save episode** shows what is still missing until the episode is complete. It then renders the redacted clip with the current filter, crop, resolution and masks. It also renders the original clip with the same crop and resolution, no filter and no masks, plus two seconds either side. Both go into the pack's `media/` folder. Saving the same episode id again replaces it.

Drafts are kept in the browser for each source title and episode range, so a reload or an update does not lose them. `studio.json` next to `pack.json` records each episode's source range, render settings and masks. **Edit a saved episode** loads a saved episode back into the form. Open **Play in Quiz Arena** to check the result.

## Windows 11 app

With the service running, open <http://127.0.0.1:8765/> in Chrome or Edge. Choose **Install app** in the editor when available, or use the browser’s install command. The installed app can open in its own window from Start. The Python service must be running for editing and rendering. On an offline launch the app shows recovery instructions. Finish edits and download exports before a reload or a normal service shutdown.

On the configured Windows 11 laptop, Clip Studio is installed in the regular Chrome profile. Reopen it from **Start → Chrome Apps → Clip Studio** or the **Clip Studio** desktop shortcut. A fresh app window starts with an empty timeline. An existing browser editing session stays in its original tab. For service startup and troubleshooting, use the [local setup guide](../LOCAL-TEST.md).
