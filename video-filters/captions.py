"""Find and hide the burned-in name captions of the World Cup compilation.

The captions ("Rivellino (Brazil) v Zaire / 1974 FIFA World Cup ...") follow
one template per compilation: two lines of bold white text in the lower fifth
of the frame, left-aligned on a fixed margin (about 10% of the frame width in
the 1974-2014 compilation, about 15.5% in FIFA's 2026 "Best Goals" videos).
They fade in, stay still for a few seconds while the footage moves under
them, and blur out.

Finding them takes a pass over the whole clip:

1. In the caption zone, white strokes are pixels that are bright, colourless
   and brighter than their surroundings (a white top-hat).
2. Strokes that stay put for several frames in a row are overlay, not footage.
   Enough of them, starting on a common left edge, make a candidate caption;
   candidates on the same edge close together in time form a run.
3. A run is a caption event when it starts at the known margin, or when its
   left edge recurs in other runs: a compilation repeats its caption
   template, while a still pitch line or a one-off graphic does not. Each
   event gets one mask: the strokes seen in at least a third of its frames.

Hiding fills each event's mask, slightly dilated, from the surrounding
pixels (normalised convolution), and widens the mask during the fade-in and
blur-out margins either side of the event. Even while the caption is steady
the mask is dilated enough to merge its letters into one smooth bar per line:
a fill in the exact shape of the letters stays readable on close-ups, where
the footage under the fixed mask moves.
"""
from dataclasses import dataclass

import cv2
import numpy as np

# Caption zone and left margin, as fractions of the frame width and height.
ZONE = (.04, .74, .80, .94)  # x0, y0, x1, y1
# The 1974-2014 compilation's margin: accepted even for a single caption.
LEFT_MARGIN = (.095, .115)
# Where any other template's margin may lie, and how far one caption's left
# edge may sit from another's on the same margin (first letters differ).
LEFT_RANGE = (.05, .40)
MARGIN_TOLERANCE = .012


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


def caption_left(steady, width, height, min_share=.0025, stray_share=.02):
    """Left edge, as a fraction of the width, of steady strokes that could be a caption, or None.

    None when the strokes are too few or start outside `LEFT_RANGE`. The
    edge is where the first `stray_share` of the strokes ends, not the very
    first stroke column: a white-shirted player standing still beside the
    caption leaves a few steady strokes left of it, and those must not move
    the edge (in FIFA's 2026 video they split one caption into fragments).
    """
    x0 = zone_box(width, height)[0]
    if steady.sum() < min_share * width * height:
        return None
    counts = steady.sum(axis=0)
    counts = np.where(counts >= max(3, height // 200), counts, 0)
    total = counts.sum()
    if not total:
        return None
    first = int(np.searchsorted(np.cumsum(counts), stray_share * total, side='right'))
    left = (first + x0) / width
    return left if LEFT_RANGE[0] <= left <= LEFT_RANGE[1] else None


def looks_like_caption(steady, width, height, min_share=.0025):
    """Steady strokes that are numerous enough and start at the known caption margin."""
    left = caption_left(steady, width, height, min_share)
    return left is not None and LEFT_MARGIN[0] <= left <= LEFT_MARGIN[1]


class _Run:
    """Candidate caption frames on one left edge, close together in time."""

    def __init__(self, start, shape):
        self.start, self.end, self.lefts = start, start, []
        self.hits, self.count = np.zeros(shape, np.uint16), 0

    @property
    def left(self):
        return float(np.median(self.lefts))

    def add(self, index, steady, left):
        self.end = index
        self.lefts.append(left)
        self.hits += steady
        self.count += 1


def caption_events(stroke_masks, width, height, steady_frames=8, max_gap=12, min_frames=15, min_share=1 / 3,
                   min_repeats=2):
    """Caption events from a sequence of per-frame stroke masks.

    A frame is a candidate when its strokes, ANDed with the previous
    `steady_frames - 1` frames, could be a caption (`caption_left`).
    Candidates on the same left edge separated by at most `max_gap` frames
    form a run; runs shorter than `min_frames` are dropped. A run is kept
    when its edge is the known `LEFT_MARGIN`, or when at least `min_repeats`
    runs share its edge.
    """
    recent, open_runs, runs = [], [], []
    for index, mask in enumerate(stroke_masks):
        recent = (recent + [mask])[-steady_frames:]
        if len(recent) < steady_frames:
            continue
        first = index - steady_frames + 1
        runs += [run for run in open_runs if first - run.end > max_gap]
        open_runs = [run for run in open_runs if first - run.end <= max_gap]
        steady = np.logical_and.reduce(recent)
        left = caption_left(steady, width, height)
        if left is None:
            continue
        run = next((run for run in open_runs if abs(run.left - left) <= MARGIN_TOLERANCE), None)
        if run is None:
            run = _Run(first, mask.shape)
            open_runs.append(run)
        run.add(index, steady, left)
    runs = [run for run in runs + open_runs if run.end - run.start + 1 >= min_frames]

    def kept(run):
        if LEFT_MARGIN[0] <= run.left <= LEFT_MARGIN[1]:
            return True
        return sum(abs(other.left - run.left) <= MARGIN_TOLERANCE for other in runs) >= min_repeats

    return sorted((Caption(run.start, run.end, run.hits >= max(1, min_share * run.count))
                   for run in runs if kept(run)), key=lambda event: event.start)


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
        # 14 px at 1080p closes the gaps between letters and words of the
        # 2026 captions; at 6 px the filled letter shapes could still be read.
        self.tight = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(14 * scale) + 1,) * 2)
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
