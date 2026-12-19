# Football quiz: agent handoff

## Context and current state

Repository: https://github.com/a-tsygankov/football-quiz. GitHub reported the repository empty on December 8, 2026; verify its state again before writing. The earlier football-quiz brainstorming conversation is not fully available in this handoff, so recover its requirements from the user or original conversation before committing to game rules or architecture. Do not confuse this project with the separate football match tracking app.

An experimental Python video-processing prototype exists: [prototype.py](https://chatgpt.com/library?file_id=libfile_fde3_f-8c68aa9608548191840dc6f1f953d051_5344f0c998288191a3f83636fb3da1a6&account_id=personal). Its source video and generated outputs were not verified for availability. Preview images: [6 seconds](https://chatgpt.com/library?file_id=libfile_fde3_f-154136dd67688191acd649f381294cde_5344f0c998288191a3f83636fb3da1a6&account_id=personal) and [12 seconds](https://chatgpt.com/library?file_id=libfile_fde3_f-2a40a1071d7c81918d08b44823885608_5344f0c998288191a3f83636fb3da1a6&account_id=personal). Ask the user for the original clip and full earlier discussion if unavailable.

## Prototype

The script processes a specific football clip into six visual experiments: grayscale, recolored uniforms, flat uniforms, shaded uniforms, head masks, and an experimental silhouette. It uses OpenCV, NumPy, Pillow and ffmpeg, with manual coordinates, fixed image dimensions and HSV thresholds specific to the clip. It covers some overlays with gray rectangles and deliberately retains a broadcaster logo. These are proof-of-concept transformations, not a general tracking or anonymization pipeline; head and body masks can miss players, and distinctive features can remain visible. It assumes `/mnt/data/*savetube*`, writes to `/mnt/data/quiz_samples`, and does not include source footage. Inspect the script and previews before reusing it.

The user had trouble downloading a roughly 25 MB ZIP, requested the original size be preserved, and reported a download link did not respond. Provide a working way to obtain the assets, avoid silently compressing them, and do not assume access to the user's Downloads folder.

## Next agent: first steps

1. Read the original discussion and inspect available footage, prototype and previews. Identify the agreed quiz format, target platforms, preferred visual treatment, game mechanics and scope; record unresolved choices instead of inventing requirements.
2. Check the repository's current state and initialize it if still empty. Document setup, source assets and reproducible commands. Keep large media out of Git unless the user chooses a suitable storage approach.
3. Run the prototype on the actual clip, record dependencies and results, and inspect representative frames and video for tracking failures, overlay leakage and visual quality. Replace hard-coded paths with configurable inputs when development proceeds.
4. Translate the confirmed requirements into a prioritized implementation plan and build the agreed first increment. Add meaningful verification for video transformation and the actual quiz flow as appropriate.
5. Provide a reliable, testable way to access outputs and document limitations and next steps. Do not claim footage or source rights, anonymization quality, or completed tests without checking.

## Suggested starting prompt

“Continue the football quiz project in a-tsygankov/football-quiz. Read football-quiz-handoff.md and the original brainstorming conversation, inspect the prototype and assets, verify the current repository state, and document the agreed requirements and gaps. Then implement the next agreed increment, test it, and report how to run and access it. Preserve the original quality of any shared sample video.”
