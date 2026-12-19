"""Night-pitch filter for Clip Studio.

Wraps video-filters/solarize.py and captions.py so the editor renders the same
look as `solarize.py <chapters> output --pivot auto --hide-captions`, the
pipeline behind output/01-modern-attacking-brilliance.mp4: burned-in name
captions are filled in, then a luma tone curve turns the grass near-black and
players light, with the curve's notch following each shot's grass brightness.
"""
import sys
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'video-filters'))
from captions import CaptionHider, find_captions  # noqa: E402
from silhouettes import is_cut, thumbnail  # noqa: E402
from solarize import NOTCH, apply, curve_lut, default_sigma, pitch_luma  # noqa: E402


def caption_hider(path):
    """A CaptionHider for the whole source video at `path` (one pass over it)."""
    cap = cv2.VideoCapture(str(path))
    try:
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = cap.get(cv2.CAP_PROP_FPS) or 25

        def frames():
            while True:
                ok, frame = cap.read()
                if not ok: return
                yield frame
        events = find_captions(frames())
    finally:
        cap.release()
    return CaptionHider(events, w, h, fps)


class NightPitch:
    """Stateful per-stream filter: call `seek()` whenever the stream jumps."""

    def __init__(self, width, height, hider=None):
        self.sigma = default_sigma(width, height)
        self.hider = hider
        self.pivot, self.lut = NOTCH, curve_lut()
        self.previous, self.settled = None, False

    def seek(self):
        self.previous, self.settled = None, False

    def prepare(self, frame, index):
        """Full-frame steps: hide captions, then track the grass level. Returns the cleaned frame."""
        if self.hider is not None:
            frame = self.hider(frame, index)
        current = thumbnail(frame)
        if is_cut(self.previous, current): self.settled = False
        self.previous = current
        measured = pitch_luma(frame)
        if measured is not None:
            # Within a shot follow slowly so the look does not pump; jump at a cut.
            self.pivot = .9 * self.pivot + .1 * measured if self.settled else measured
            self.settled = True
            self.lut = curve_lut(self.pivot)
        return frame

    def render(self, frame):
        """Apply the tone curve to an (already cropped) frame."""
        return apply(frame, self.lut, self.sigma)
