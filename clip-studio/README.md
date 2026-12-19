# Clip Studio

Run the loopback-only service with Python 3.10+, FFmpeg and ffprobe on PATH. From the repository root on Windows, run `./scripts/local-test.ps1` to install dependencies, run the integration tests and serve the editor at <http://127.0.0.1:8765/>. Add `-TestOnly` to exit after testing. The editor and service report their versions at `/health`.

Import an authorized YouTube video up to five minutes long or upload a local file (250 MiB maximum). Imports create a silent constant-frame-rate editing copy. With the video paused, use the frame buttons or Left/Right to step one frame and Shift+Left/Right to step about one second. Focus the page background for shortcuts. Center the fine slider to move within one second of the playhead. Range ends are exclusive.

Export up to 60 seconds of retained footage with crop, transitions and night-pitch, neutral or grayscale filtering. Moving faces and shirt numbers can remain visible. Selected parts can be downloaded as individual MP4s or packaged in a ZIP. A source or prefix change starts a fresh numbering batch. Identical renders and per-source caption detection are reused for the lifetime of the service. Download exports before restarting and finish edits before reloading.

The installable editor requires the local service for media. On startup, reconnect and return to the tab it checks the service for an editor update. An update notice leaves the timeline and downloads open. The service worker provides an offline startup message and stores no media.

FFmpeg tests NVENC by encoding real frames. A compatible GPU, driver **and FFmpeg build** are required. On the validation laptop FFmpeg 8.0 worked with NVIDIA driver 597.16. FFmpeg 9.1 required a newer driver and fell back to libx264. See [the journal](JOURNAL.md) for timings, runtime versions and limitations.
