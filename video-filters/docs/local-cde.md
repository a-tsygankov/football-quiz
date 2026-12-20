# Local C/D/E render

From the `video-filters/` folder in PowerShell, run the installed renderer with a new output directory.

```powershell
.venv/Scripts/python render_cde.py football-anonymization-samples/quiz_samples/B-recolor.mp4 outputs/cde-next
```

The standalone B sample is the color source for the local run. The comparison MP4 shows the same sequence in six reduced panels. The renderer also accepts the original 480×854 color clip from the handoff and crops rows 126–727. Timing, kit colors and overlay coordinates are specific to this edit. Both paths produce silent 480×602 H.264 files.

YOLO11s instance segmentation limits kit-color replacement to detected people. Pose landmarks locate heads, with a bounding-box estimate when landmarks are missing. C uses solid gray tones, D retains low-frequency shading, and E adds opaque head masks to D. Detection and pose run on CUDA, OpenCV processes masks on the CPU, and FFmpeg encodes with NVENC.

## Recreate the environment

Use an NVIDIA GPU with CUDA 12.8 driver support and NVENC. Run from the `video-filters/` folder with uv installed.

```powershell
uv venv --python 3.12 .venv
uv pip install --python .venv/Scripts/python.exe --torch-backend=cu128 torch==2.11.0 torchvision==0.26.0 ultralytics==8.4.231 opencv-python==5.1.0.95 numpy==2.5.5 imageio-ffmpeg==0.6.0
curl.exe -fL https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11s-seg.pt -o yolo11s-seg.pt
curl.exe -fL https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11s-pose.pt -o yolo11s-pose.pt
```

## Experimental garment model

The optional YOLO11n-seg checkpoint in `outputs/garments/shirt-shorts.pt` predicts shirt and shorts masks on padded 160×224 player crops. The renderer still uses the existing person detector to propose crops, team color evidence to choose the gray tone, and pose landmarks for E. The original rendering command uses the color-based method.

```powershell
.venv/Scripts/python render_cde.py football-anonymization-samples/quiz_samples/B-recolor.mp4 outputs/garment-next --garment-model outputs/garments/shirt-shorts.pt
.venv/Scripts/python evaluate_garments.py outputs/garments/holdout.mp4 outputs/garments/shirt-shorts.pt
```

The local run fine-tuned the nano checkpoint for 24 epochs on 134 crops from B. SegFormer generated approximate garment polygons from its upper-clothes and pants classes. On this clip the lower garment is shorts. The 36 validation crops come from separate time blocks in the same clip and also use generated labels.

To reproduce training, install `transformers==4.57.1` and `safetensors` in the existing environment. Place the teacher's config.json, preprocessor_config.json and model.safetensors in `outputs/garments/teacher/`, and place yolo11n-seg.pt in the `video-filters/` folder. Run `.venv/Scripts/python train_garments.py`. The best checkpoint is in the training run's weights directory. [Teacher checkpoint](https://huggingface.co/mattmdjaga/segformer_b2_clothes) · [YOLO starting weights](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n-seg.pt)

The separate evaluation uses the 750-frame example video linked from Football Analysis. Save it as `outputs/garments/holdout.mp4`. Six manually traced player crops and two officials from frames 0, 250 and 500 are specified in garment-holdout.json. The evaluator compares both methods on the same native-scale 480×602 windows and uses the match's white and lime color swatches for both. These swatches were configured after the original team-color check failed. The match contributed no training images. The four preview columns show source, manual labels, color method and learned method. [Evaluation video source](https://github.com/abdullahtarek/football_analysis#sample-video)

On those six player crops the color method achieved 0.545 combined garment IoU and the learned method achieved 0.561. Player kit recall was 0.796 and 0.917 respectively. On the two officials, 5.17% and 13.71% of crop pixels were recolored respectively. Direct evaluation of the model on the six reference player crops produced shirt IoU 0.482 and shorts IoU 0.100. Combined rendering metrics merge the classes because both receive the same color. This small sample supports further experiments. Keep the color method as the default for the handoff clip.

## Black-and-white treatment

Run the following from the `video-filters/` folder to generate one silent grayscale MP4. The color sample guides detection and team assignment. The monochrome output uses opaque player silhouettes, face masking, and a softened stadium background to obscure kit printing, faces, and advertising. The wide-to-close cut is at frame 288 in this edit.

```powershell
.venv/Scripts/python render_cde.py football-anonymization-samples/quiz_samples/B-recolor.mp4 outputs/bw-next --monochrome
```

## Solo-goal short

`render_solo_goal.py` is a clip-specific reconstruction for the 364-frame solo-goal source. It retains the 720×1280 frame and 30 fps, replaces the duplicated picture strips with a neutral matte, and exports silent H.264. The central action is rebuilt from smoothed grass intensity, solid player silhouettes, neutral field markings and a ball marker. Hand-checked ball and post positions assist the dribble and goal shots. Those coordinates are specific to this edit.

```powershell
$clip = Get-Item -LiteralPath '5-defenders-1-messi-the-unbelievable-solo-goal-you-have-to-see-1280-ytshorts.savetube.me.mp4'
.venv/Scripts/python render_solo_goal.py $clip.FullName outputs/solo-goal/quiz-next.mp4
```

For stronger visual anonymization, use `--markers`. This draws equal-size player markers within each camera view, approximate pitch references and an interpolated ball path on a synthetic grayscale field. Track association and smoothing reset at each cut. During frames 213–219 the ball is occluded and its marker is omitted. The spacing and timing of the play can still identify a familiar goal.

```powershell
uv pip install --python .venv/Scripts/python.exe scipy==1.18.1
.venv/Scripts/python render_solo_goal.py $clip.FullName outputs/solo-goal/tactical-next.mp4 --markers
```

## Team silhouettes (any clip)

`silhouettes.py` converts every video in a folder into a silent H.264 MP4 with the same size, frame rate and frame count. Each player is drawn as a solid shape. One team is white and the other is black, on a heavily blurred, low-contrast version of the frame, and the ball is a white disc. Unlike the renderers above, it has no clip-specific coordinates or colour thresholds.

```powershell
.venv/Scripts/python silhouettes.py <input-folder> <output-folder> --preview
```

The script makes three passes over each video. It uses YOLO11x-seg by default. Download its weights once into the `video-filters/` folder:

```powershell
curl.exe -fL https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11x-seg.pt -o yolo11x-seg.pt
```

1. **Learning the kits.** The detector runs on about 120 evenly spaced frames. People whose feet are not on grass are dropped, which removes the crowd and the advertising boards. For each remaining person, the mean Lab colour of the eroded shirt band is clustered. A small third cluster (under 22 % of samples) is treated as referees or keepers and ignored. The lighter of the two team colours becomes white.
2. **Players.** People are detected in every frame down to confidence 0.1, because blurred broadcast players often score 0.1–0.3. A frame-to-frame IoU tracker, reset at scene cuts, matches each detection against where the player is expected to be. It also keeps a majority vote of each player's team, so colours do not flicker. To stop silhouettes shimmering:
   - Backward optical flow (OpenCV DIS) is computed between consecutive frames. Each player's previous outline is warped along it, so running and limb movement are followed. The outline is then averaged with the new detection (40 % new, 60 % history), lightly blurred, and thresholded with hysteresis: a pixel turns on at 0.5 and only turns off below 0.3.
   - A player the detector loses is carried along the optical flow for up to `--hold` frames (default 15).
   - Whether someone is standing on grass is decided by a running vote per player, so touchline staff don't blink in and out.

   Nearer players are drawn over farther ones. Frames go to a temporary lossless FFV1 file next to the output.
3. **Ball.** Every ball detection down to confidence 0.03, with grass around it, is kept as a candidate. Within each shot, candidates are linked into short paths. The strongest non-overlapping paths are kept and lone weak detections are dropped. Gaps of up to `--ball-gap` seconds (default 1) are interpolated when the implied speed is plausible. Each run is held 3 frames at its ends and lightly smoothed. The ball is drawn onto the player frames during the final H.264 encode.

Useful options:
- `--swap` exchanges the two colours.
- `--background gray` replaces the blurred frame with flat mid-gray, which hides the broadcast completely.
- `--no-ball` leaves the ball out.
- `--hold` sets how many frames a lost player is still drawn. Use 0 to turn this off.
- `--ball-gap` sets the longest ball gap that is filled, in seconds.
- `--officials-share` tunes how referees and keepers are split off.
- `--model yolo11s-seg.pt` is about 4× faster, but finds the ball less often.
- `--preview` writes a source/output JPG for three moments of each clip.

Existing outputs are skipped unless `--overwrite` is given. Unit tests: `.venv/Scripts/python -m pytest tests/test_silhouettes.py`.

Known limitations:
- Referees, keepers and touchline staff on grass are drawn in the colour of the nearest team.
- Overlapping players of the same team merge into one shape.
- With the default blurred background, each player has a faint dark halo, and large broadcast shapes such as overlay boxes stay faintly visible.
- Shadows are occasionally included in a mask.
- In very blurred clips the detector still misses some players for longer than the hold, and their outlines stay rough. B-recolor, the prototype's recoloured edit, is the worst case.
- A filled ball gap is a straight line. A ball that changes direction while unseen (a deflection or a bounce) takes a short cut.

## Night-pitch solarise filter

`solarize.py` reproduces the look of the app-made clip `5-defenders-1-messi-the-unbelievable-solo.mp4`: dark grass, light players, and dark outlines on edges. There is no detection, so it is fast and nothing shimmers.

```powershell
.venv/Scripts/python solarize.py <input-folder-or-video> <output-folder>
```

The effect was measured by aligning the app's output with its source. The app trims the first 22 source frames, zooms in slightly and adds frames at the end. Each output pixel turned out to be a fixed tone curve of the source pixel's BT.601 luma, nothing more:
- The grass brightness (luma 75–105) maps to near-black, around 30.
- Anything darker than the grass rises to light gray, around 110–150.
- Anything brighter becomes light gray to white, compressed to a maximum of about 212.
- Edges that cross the grass brightness pass through the dark notch, which draws the outlines.
- Blue sits about 8 levels higher than red and green, a faint cool tint.

`CURVE` and `BLUE_TINT` in the script hold the measured control points. On aligned frames the reproduction differs from the app by 8 gray levels on average, against 43 for plain grayscale. It explains a median 89 % of the app's per-frame variance.

The notch is fixed at luma 92, where the grass sits in that clip. For footage with lighter or darker grass, `--pivot auto` moves the notch to each frame's median grass luma. It follows slowly within a shot and jumps at a cut. Black-and-white archive footage has no green to find, so it uses the most common luma in the lower two thirds of the frame instead.

Before the curve, the luma is blurred by 1.4 px per 720 px of frame (about 2.1 px at 1080p; set it with `--smooth`). The notch is steep, so without the blur, grain in the grass flickers between black and gray. This blur also matches the app more closely: the average difference drops from 8.6 to 6.8 gray levels. Output is silent H.264 at the source size; the app's own output also has no usable audio.

### Chapters of a YouTube compilation

`split_chapters.py` cuts a video into one frame-accurate file per chapter, named `NN-chapter-title.mp4`. It re-encodes to H.264 and keeps the audio. The chapter list is a JSON file. For the World Cup goals compilation it was read from the YouTube page, and it is stored next to the video:

```powershell
.venv/Scripts/python split_chapters.py input/the-best-ever-fifa-world-cup-goals-part-1-1080-ytshorts.savetube.me.mp4 input/the-best-ever-fifa-world-cup-goals-part-1-1080-ytshorts.savetube.me.chapters.json input/chapters
.venv/Scripts/python solarize.py input/chapters output --pivot auto --hide-captions
```

That video's chapters mix colour broadcasts with black-and-white archive footage, and the grass brightness ranges from luma 46 to 141. Use `--pivot auto` for it.

The compilation burns in a name caption for each goal (player, team, opponent, tournament), which would give quiz answers away. `--hide-captions` removes them (`captions.py`). Each compilation uses one template: two lines of white text, left-aligned on a fixed margin (about 10% of the frame width in this compilation, about 15.5% in FIFA's 2026 "Best Goals" videos), in the lower fifth of the frame, steady for about 4 s, fading in over about 15 frames and blurring out over about 4.

- **Finding them** takes a first pass over the clip. White strokes in the caption zone that stay still for 8 frames in a row while the footage moves, and that start on a common left edge, mark a candidate frame; nearby candidates on the same edge form a run. A run is a caption event when it starts at this compilation's margin or when its left edge recurs in at least one other run, so a new template is learned from the clip while a still pitch line or one-off graphic is ignored. Each event gets one stroke mask.
- **Hiding them** fills the mask, slightly grown, from the colours around it, with the glow ring around the text left out of the fill. The mask covers the fade-in from 0.25 s before the steady text and grows much wider for the blur-out.
- **Limit:** the mask is fixed for the caption's 4 s, so a player running through the caption area loses part of their outline there.

## Earlier prototypes

`render_cde.py`, `monochrome.py`, `garment_masks.py`, `train_garments.py`, `evaluate_garments.py`, `render_solo_goal.py` and `solo_markers.py` are the earlier YOLO renderers described above; run them from this folder (`evaluate_garments.py` reads `docs/garment-holdout.json`). `docs/football-quiz-handoff.md` is the original December 8 handoff note, kept for history.
