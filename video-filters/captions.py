"""Find and hide the burned-in name captions of the World Cup compilation.

The captions ("Rivellino (Brazil) v Zaire / 1974 FIFA World Cup ...") always
use the same template: two lines of bold white text, left-aligned at about
10% of the frame width, in the lower fifth of the frame. They fade in, stay
still for a few seconds while the footage moves under them, and blur out.

Finding them takes a pass over the whole clip:

1. In the caption zone, white strokes are pixels that are bright, colourless
   and brighter than their surroundings (a white top-hat).
2. Strokes that stay put for several frames in a row are overlay, not footage;
   a frame holds a caption when enough of them start at the caption's left
   margin.
3. Runs of such frames become caption events, each with one mask: the strokes
   seen in at least a third of its frames.

Hiding fills each event's mask, slightly dilated, from the surrounding
pixels (normalised convolution), and widens the mask during the fade-in and
blur-out margins either side of the event.
"""
from dataclasses import dataclass

import cv2
import numpy as np

# Caption zone and left margin, as fractions of the frame width and height.
ZONE = (.08, .74, .80, .94)  # x0, y0, x1, y1
LEFT_MARGIN = (.095, .115)


@dataclass
class Caption:
    start: int  # first frame with a steady caption
    end: int  # last frame with a steady caption
    mask: np.ndarray  # bool, the size of the caption zone


def zone_box(width, height):
    x0, y0, x1, y1 = ZONE
    return int(x0 * width), int(y0 * height), int(x1 * width), int(y1 * height)


def strokes(frame):
    """Bool mask of white text strokes inside the caption zone."""
    height, width = frame.shape[:2]
    x0, y0, x1, y1 = zone_box(width, height)
    zone = frame[y0:y1, x0:x1]
    gray = cv2.cvtColor(zone, cv2.COLOR_BGR2GRAY)
    size = max(3, int(round(21 * height / 1080)) | 1)
    top_hat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_RECT, (size, size)))
    saturation = cv2.cvtColor(zone, cv2.COLOR_BGR2HSV)[..., 1]
    return (top_hat > 60) & (gray > 170) & (saturation < 60)


def looks_like_caption(steady, width, height, min_share=.0025):
    """Steady strokes that are numerous enough and start at the caption's left margin."""
    x0 = zone_box(width, height)[0]
    if steady.sum() < min_share * width * height:
        return False
    columns = np.flatnonzero(steady.sum(axis=0) >= max(3, height // 200))
    if not len(columns):
        return False
    left = (columns[0] + x0) / width
    return LEFT_MARGIN[0] <= left <= LEFT_MARGIN[1]


def caption_events(stroke_masks, width, height, steady_frames=8, max_gap=12, min_frames=15, min_share=1 / 3):
    """Caption events from a sequence of per-frame stroke masks.

    A frame counts when its strokes, ANDed with the previous
    `steady_frames - 1` frames, look like a caption. Runs of counting frames
    separated by at most `max_gap` frames are merged; runs shorter than
    `min_frames` are dropped.
    """
    events, recent = [], []
    run = None  # [start, end, hit count, frames]
    for index, mask in enumerate(stroke_masks):
        recent = (recent + [mask])[-steady_frames:]
        steady = np.logical_and.reduce(recent) if len(recent) == steady_frames else None
        if steady is not None and looks_like_caption(steady, width, height):
            first = index - steady_frames + 1
            if run is not None and first - run[1] <= max_gap:
                run[1] = index
            else:
                if run is not None:
                    events.append(run)
                run = [first, index, np.zeros(mask.shape, np.uint16), 0]
            run[2] += steady
            run[3] += 1
    if run is not None:
        events.append(run)
    return [Caption(start, end, hits >= max(1, min_share * count))
            for start, end, hits, count in events if end - start + 1 >= min_frames]


def find_captions(frames, **options):
    """Caption events of a clip, from an iterable of BGR frames."""
    size = []

    def masks():
        for frame in frames:
            if not size:
                size.extend(frame.shape[1::-1])
            yield strokes(frame)

    stroke_masks = masks()
    first = next(stroke_masks, None)
    if first is None:
        return []

    def chained():
        yield first
        yield from stroke_masks

    return caption_events(chained(), size[0], size[1], **options)


def fill(frame, mask, sigma, known=None):
    """Replace the masked pixels with a smooth fill from the known pixels around them.

    `known` (default: everything outside `mask`) picks the pixels the fill
    colour comes from; leaving out a ring around the mask keeps a text's glow
    out of the fill.

    Push-pull: the known pixels are averaged on a Gaussian pyramid, and each
    level falls back on the coarser one where it has too few known pixels, so
    holes of any width get the colour of their surroundings.
    """
    keep = ((~mask) if known is None else (known & ~mask)).astype(np.float32)
    total = cv2.GaussianBlur(frame.astype(np.float32) * keep[..., None], (0, 0), sigma)
    weight = cv2.GaussianBlur(keep, (0, 0), sigma)
    pyramid = [(total, weight)]
    while min(weight.shape) > 8:
        total, weight = cv2.pyrDown(total), cv2.pyrDown(weight)
        pyramid.append((total, weight))
    average = frame[keep > 0].mean(axis=0) if keep.any() else np.full(3, 128.)
    color = None
    for total, weight in reversed(pyramid):
        own = total / np.maximum(weight, 1e-6)[..., None]
        if color is None:
            color = np.where(weight[..., None] > 1e-6, own, average.astype(np.float32))
        else:
            coarse = cv2.resize(color, weight.shape[::-1], interpolation=cv2.INTER_LINEAR)
            alpha = np.clip(weight * 2, 0, 1)[..., None]
            color = alpha * own + (1 - alpha) * coarse
    out = frame.copy()
    out[mask] = np.clip(color[mask], 0, 255).astype(np.uint8)
    return out


class CaptionHider:
    """Hides caption events frame by frame, fade-in and blur-out included.

    Measured on the compilation: the text starts fading in about 4 frames
    (0.16 s) before it is steady enough to detect, and blurs out over the
    last frame of the event and the 3 after it. The blur spreads the text,
    so from `blur` seconds before the end the mask is dilated much wider.
    """

    def __init__(self, events, width, height, fps, before=.25, after=.2, blur=.1):
        self.events = events
        self.box = zone_box(width, height)
        self.before, self.after, self.blur = (int(round(seconds * fps)) for seconds in (before, after, blur))
        scale = height / 1080
        self.tight = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(6 * scale) + 1,) * 2)
        self.wide = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(36 * scale) + 1,) * 2)
        self.ring = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(10 * scale) + 1,) * 2)
        self.sigma = 12 * scale
        self._cache = {}

    def mask(self, index):
        """Zone-sized bool mask to fill at frame `index`, or None."""
        masks = []
        for number, event in enumerate(self.events):
            if event.start - self.before <= index <= event.end + self.after:
                fading = index >= event.end - self.blur
                key = (number, fading)
                if key not in self._cache:
                    grown = cv2.dilate(event.mask.astype(np.uint8), self.wide if fading else self.tight)
                    self._cache[key] = grown.astype(bool)
                masks.append(self._cache[key])
        return np.logical_or.reduce(masks) if masks else None

    def __call__(self, frame, index):
        mask = self.mask(index)
        if mask is None:
            return frame
        x0, y0, x1, y1 = self.box
        pad = int(3 * self.sigma)
        px0, py0 = max(0, x0 - pad), max(0, y0 - pad)
        px1, py1 = min(frame.shape[1], x1 + pad), min(frame.shape[0], y1 + pad)
        region = np.zeros((py1 - py0, px1 - px0), np.uint8)
        region[y0 - py0:y1 - py0, x0 - px0:x1 - px0] = mask
        known = cv2.dilate(region, self.ring) == 0
        out = frame.copy()
        out[py0:py1, px0:px1] = fill(frame[py0:py1, px0:px1], region.astype(bool), self.sigma, known)
        return out
