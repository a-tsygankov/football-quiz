"""Night-pitch solarise filter: dark grass, light players, outlined edges.

Reproduces the look of the "EFFECT.APP" clip
(5-defenders-1-messi-the-unbelievable-solo.mp4). Measured against its source,
that effect is a fixed tone curve applied to luma (BT.601 gray). The curve has
a narrow notch at luma ~92, which is where the grass sits:

- the grass (luma 75-105) drops to near-black (~30);
- anything darker than the grass (dark kits, shadows, hair) rises to light
  gray (~110-150), and anything brighter (white kits, lines, ball, skin)
  becomes light gray to white, compressed so white tops out at ~212;
- every edge that crosses the grass brightness passes through the notch, so
  it gets a dark outline, which gives the cartoon contours;
- blue sits ~8 levels above red and green, a faint cool tint.

The fixed curve matches the app on frames where the two videos align. With
`--pivot auto` the notch follows each frame's grass brightness instead, for
clips whose grass is lighter or darker than this one. `--hide-captions`
removes burned-in name captions first (see captions.py).

    .venv/Scripts/python solarize.py <input-folder-or-video> <output-folder>
"""
import argparse
import sys
from pathlib import Path

import cv2
import numpy as np

from captions import CaptionHider, find_captions
from silhouettes import VIDEO_EXTENSIONS, frames, grass_mask, is_cut, thumbnail

# (luma, gray) control points measured from the app's output, and the extra
# blue it adds. The notch centre is at luma 92.
CURVE = [(0, 152), (15, 147), (30, 137), (40, 126), (50, 108), (55, 94), (60, 88), (65, 75), (70, 57),
         (75, 44), (80, 37), (85, 31), (90, 29), (95, 29), (100, 33), (105, 40), (110, 55), (115, 84),
         (120, 109), (125, 112), (130, 120), (140, 137), (150, 149), (165, 163), (180, 173), (195, 182),
         (210, 194), (225, 200), (240, 207), (255, 212)]
BLUE_TINT = [(0, 8), (180, 7), (210, 3), (240, 1), (255, 2)]
NOTCH = 92


def curve_lut(pivot=NOTCH):
    """256x3 uint8 BGR lookup table, with the notch moved from luma 92 to `pivot`."""
    luma = np.arange(256, dtype=np.float32)
    # Shift the curve horizontally; keep its ends pinned to 0 and 255.
    source = np.where(luma <= pivot, luma * NOTCH / max(pivot, 1),
                      NOTCH + (luma - pivot) * (255 - NOTCH) / max(255 - pivot, 1))
    xs, ys = zip(*CURVE)
    gray = np.interp(source, xs, ys)
    bx, by = zip(*BLUE_TINT)
    blue = gray + np.interp(source, bx, by)
    return np.clip(np.round(np.stack([blue, gray, gray], axis=1)), 0, 255).astype(np.uint8)


def apply(frame, lut, sigma=0.):
    """Filter one BGR frame with a 256x3 BGR lookup table.

    `sigma` blurs the luma first. The notch is steep, so without it grain and
    compression noise in the grass flicker between black and gray.
    """
    luma = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    if sigma > 0:
        luma = cv2.GaussianBlur(luma, (0, 0), sigma)
    return lut[luma]


def default_sigma(width, height):
    """Pre-blur matched to the app: 1.4 px at 720 px, scaled with the frame size."""
    return 1.4 * min(width, height) / 720


def grass_luma(frame):
    """Median luma of grass pixels, or None when little grass is visible."""
    grass = grass_mask(frame)
    if grass.mean() < .05:
        return None
    return float(np.median(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)[grass]))


def pitch_luma(frame):
    """Brightness to put the notch on: grass luma, or for black-and-white footage the main field tone.

    Archive footage has no green to find, so for an almost colourless frame
    the most common luma in its lower two thirds (usually the pitch) is used.
    """
    measured = grass_luma(frame)
    if measured is not None:
        return measured
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    if hsv[..., 1].mean() > 25:
        return None  # a colour frame without grass: crowd, close-up, graphics
    lower = cv2.cvtColor(frame[frame.shape[0] // 3:], cv2.COLOR_BGR2GRAY)
    histogram = np.convolve(np.bincount(lower.ravel(), minlength=256), np.ones(9) / 9, mode="same")
    return float(histogram[16:240].argmax() + 16)


def encoder(path, width, height, fps, crf):
    import subprocess
    import imageio_ffmpeg
    command = [
        imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{width}x{height}", "-r", f"{fps:.6f}", "-i", "-",
        "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-crf", str(crf), "-preset", "medium",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(path),
    ]
    return subprocess.Popen(command, stdin=subprocess.PIPE)


def render(path, out_path, args):
    capture = cv2.VideoCapture(str(path))
    width, height = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH)), int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = capture.get(cv2.CAP_PROP_FPS) or 25
    capture.release()
    writer = encoder(out_path, width, height, fps, args.crf)
    sigma = default_sigma(width, height) if args.smooth is None else args.smooth
    hide = None
    if args.hide_captions:
        events = find_captions(frame for _, frame in frames(path))
        print(f"  {len(events)} caption(s): " + ", ".join(f"{e.start / fps:.1f}-{e.end / fps:.1f}s" for e in events))
        hide = CaptionHider(events, width, height, fps)
    pivot, lut, previous, settled = NOTCH, curve_lut(), None, False
    try:
        for index, frame in frames(path):
            if hide is not None:
                frame = hide(frame, index)
            if args.pivot == "auto":
                current = thumbnail(frame)
                if is_cut(previous, current):
                    settled = False  # new shot: take its grass level straight away
                previous = current
                measured = pitch_luma(frame)
                if measured is not None:
                    # Within a shot follow slowly, so the look does not pump.
                    pivot = .9 * pivot + .1 * measured if settled else measured
                    settled = True
                    lut = curve_lut(pivot)
            writer.stdin.write(apply(frame, lut, sigma).tobytes())
    finally:
        writer.stdin.close()
        if writer.wait() != 0:
            raise RuntimeError(f"ffmpeg failed while writing {out_path}")


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("input", type=Path, help="folder of videos (or a single video file)")
    parser.add_argument("output", type=Path, help="folder for the filtered MP4s")
    parser.add_argument("--pivot", choices=["fixed", "auto"], default="fixed",
                        help="fixed: the app's curve exactly (notch at luma 92); auto: notch follows the grass")
    parser.add_argument("--smooth", type=float, default=None,
                        help="luma blur in px before the curve; default matches the app (1.4 px per 720 px of frame)")
    parser.add_argument("--hide-captions", action="store_true",
                        help="find and remove the compilation's burned-in name captions before filtering")
    parser.add_argument("--crf", type=int, default=18, help="x264 quality (lower is better)")
    parser.add_argument("--overwrite", action="store_true")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    videos = [args.input] if args.input.is_file() else sorted(
        p for p in args.input.iterdir() if p.suffix.lower() in VIDEO_EXTENSIONS)
    if not videos:
        sys.exit(f"no videos found in {args.input}")
    args.output.mkdir(parents=True, exist_ok=True)
    for path in videos:
        out_path = args.output / f"{path.stem}.mp4"
        if out_path.exists() and not args.overwrite:
            print(f"skip {path.name}: {out_path} exists")
            continue
        print(f"{path.name} -> {out_path}")
        render(path, out_path, args)


if __name__ == "__main__":
    main()
