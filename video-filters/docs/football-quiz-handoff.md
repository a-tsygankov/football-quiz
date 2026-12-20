# Football Quiz maintainer handoff

## Current release

Clip Studio editor and service 0.5.0 shipped on main at `5f60af7`. Quiz Arena 0.2.0 plays pack format 1 (see [Quiz Arena](../../quiz-arena/README.md)). Editor 0.6.0 and service 0.7.0 add quiz authoring: the **Quiz questions** panel saves episodes into local packs (see [the editor guide](../../clip-studio/README.md#writing-quiz-questions)). Editor 0.7.0 and service 0.8.0 add catalog wrong options, giveaway warnings and the AI helper. Editor 0.8.0, service 0.9.0, Quiz Arena 0.3.0 and the cloud Worker 0.1.0 add publishing and online play; deployment steps are in [cloud/README.md](../../cloud/README.md). Quiz Arena 0.4.0, service 0.10.0 and the cloud Worker 0.2.0 add party rooms (a Durable Object per room, QR join, rule presets, results history). Quiz Arena 0.5.0, editor 0.9.0, service 0.11.0 and cloud 0.3.0 add the Teams preset and calibrated difficulty from online answers. Service 0.12.0 adds `POST /shutdown` and `pid` in `/health` for the `scripts/clip.ps1` and `scripts/clip.sh` start and stop scripts. The Windows deployment serves the editor at the loopback root and the quiz at `/quiz/`. The regular Chrome profile has Clip Studio installed as a standalone app with Start and desktop shortcuts. The Python service must be running to edit or export. [Release PR](https://github.com/a-tsygankov/football-quiz/pull/10) · [Passing main CI](https://github.com/a-tsygankov/football-quiz/actions/runs/50562917714)

## Continuing work

- Check the working tree before pulling. Local footage, generated outputs, models and experiment scripts may be untracked. Stage changes by path.
- Use a separate loopback port and browser profile for candidate testing so the running editor can keep its current source and cuts. Before a service restart, download needed exports. The 0.5.0 rollout explicitly transferred six media files, including three registered exports, and verified their hashes at the original URLs. Ordinary restarts do not perform that transfer.
- Follow the bottom timeline and Episodes workflow in the [editor guide](../../clip-studio/README.md). The desktop picture, frame boundaries, episode playback, crop-aware export dimensions and cached exports have browser or real-footage coverage. [Setup and acceptance tests](../../LOCAL-TEST.md) · [Journal and benchmark conditions](../../clip-studio/JOURNAL.md)
- For changes to the editor, service, Quiz Arena or project format, follow the independent versioning and release rules in [AGENTS.md](../../AGENTS.md). Verify the PR checks, main checks and running local version after release.

## Historical filter prototype

These notes describe the December 8 experiment. The maintained local filters and their reproduction steps are documented in the [filter guide](local-cde.md).

An experimental Python video-processing prototype exists: [prototype.py](https://chatgpt.com/library?file_id=libfile_fde3_f-8c68aa9608548191840dc6f1f953d051_5344f0c998288191a3f83636fb3da1a6&account_id=personal). Its source video and generated outputs were not verified for availability. Preview images: [6 seconds](https://chatgpt.com/library?file_id=libfile_fde3_f-154136dd67688191acd649f381294cde_5344f0c998288191a3f83636fb3da1a6&account_id=personal) and [12 seconds](https://chatgpt.com/library?file_id=libfile_fde3_f-2a40a1071d7c81918d08b44823885608_5344f0c998288191a3f83636fb3da1a6&account_id=personal). Ask the user for the original clip and full earlier discussion if unavailable.

## Prototype

The script processes a specific football clip into six visual experiments: grayscale, recolored uniforms, flat uniforms, shaded uniforms, head masks, and an experimental silhouette. It uses OpenCV, NumPy, Pillow and ffmpeg, with manual coordinates, fixed image dimensions and HSV thresholds specific to the clip. It covers some overlays with gray rectangles and deliberately retains a broadcaster logo. These are proof-of-concept transformations, not a general tracking or anonymization pipeline; head and body masks can miss players, and distinctive features can remain visible. It assumes `/mnt/data/*savetube*`, writes to `/mnt/data/quiz_samples`, and does not include source footage. Inspect the script and previews before reusing it.

The user had trouble downloading a roughly 25 MB ZIP, requested the original size be preserved, and reported a download link did not respond. Provide a working way to obtain the assets, avoid silently compressing them, and do not assume access to the user's Downloads folder.
