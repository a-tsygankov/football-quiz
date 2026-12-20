"""Find and hide burned-in names: lower-third captions and centred title cards.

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
3. A run is a caption event when it starts at the known margin, when its
   left edge recurs in other runs (a compilation repeats its caption
   template), or when its strokes are shaped like text (`text_like`: many
   letter-sized pieces, which a still pitch line or a logo is not; this
   catches a broadcaster's one-off "Clarence Seedorf / Real Madrid"). Each
   event gets one mask: the strokes seen in at least a third of its frames.
   A one-off caption is filled as a box reaching above its white text
   (`one_off_box`), since its name line may be tinted rather than white.

Title cards ("Nr. 5 / Roberto Carlos" in fan-made top-5 videos) are large
centred text in the middle of the frame, fading in and out over about 0.6 s
each way. In `TITLE_ZONE`, a frame's steady strokes hold a title card when
they contain a compact, symmetric block of even, letter-sized pieces on one
to three rows (`title_box`); crowds, ad boards and pitch lines do not. Such
frames with overlapping boxes form a run, and the mask is every stroke seen
steady in the box. Cards are hidden from 0.7 s before to 0.7 s after their
steady part; outside it the whole box is filled, because the card may move
with a wipe transition.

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
ZONE = (.04, .74, .80, .97)  # x0, y0, x1, y1
# Where centred title cards sit (above the caption zone).
TITLE_ZONE = (.05, .10, .95, .74)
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
    mask: np.ndarray  # bool, the size of the event's zone
    title: bool = False  # a centred title card in TITLE_ZONE rather than a caption in ZONE
    # Title cards: the letters' box, filled during the fades. One-off captions:
    # the box filled throughout (see `one_off_box`). (x0, y0, x1, y1), zone pixels.
    box: tuple = None

    @property
    def zone(self):
        return TITLE_ZONE if self.title else ZONE


def zone_box(width, height, zone=ZONE):
    x0, y0, x1, y1 = zone
    return int(x0 * width), int(y0 * height), int(x1 * width), int(y1 * height)


def strokes(frame, zone=ZONE):
    """Bool mask of white text strokes inside `zone` (default: the caption zone).

    The top-hat is 21 px at 1080p for captions and 41 px for title cards,
    whose letters are about twice as tall and have thicker strokes.
    """
    height, width = frame.shape[:2]
    x0, y0, x1, y1 = zone_box(width, height, zone)
    base = 41 if zone == TITLE_ZONE else 21
    zone = frame[y0:y1, x0:x1]
    gray = cv2.cvtColor(zone, cv2.COLOR_BGR2GRAY)
    size = max(3, int(round(base * height / 1080)) | 1)
    top_hat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_RECT, (size, size)))
    saturation = cv2.cvtColor(zone, cv2.COLOR_BGR2HSV)[..., 1]
    return (top_hat > 60) & (gray > 170) & (saturation < 60)


def caption_left(steady, width, height, min_share=.0015, stray_share=.02):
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


def text_like(mask, height, min_letters=5, min_share=.5):
    """True when a stroke mask looks like written text.

    Text breaks into many letter-sized pieces (about 1.2-20% of the frame
    height tall, narrower than they are wide times three) that hold most of
    the strokes; a pitch line, an ad board edge or a logo does not.
    """
    mask = np.ascontiguousarray(mask, np.uint8)
    total = int(mask.sum())
    if not total:
        return False
    count, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    low, high = max(3, .012 * height), .2 * height
    letters = [stats[i] for i in range(1, count)
               if low <= stats[i][cv2.CC_STAT_HEIGHT] <= high
               and stats[i][cv2.CC_STAT_WIDTH] <= 3 * stats[i][cv2.CC_STAT_HEIGHT]]
    return len(letters) >= min_letters and sum(int(l[cv2.CC_STAT_AREA]) for l in letters) >= min_share * total


def title_box(steady, width, height, min_share=.002, min_letters=6, letter_height=(.035, .16),
              max_height=.35, min_width=.2, symmetry=.08):
    """Box (x0, y0, x1, y1, zone pixels) of a centred title card in steady TITLE_ZONE strokes, or None.

    A title card is large text: at least `min_letters` letter-sized pieces
    (`letter_height`, as fractions of the frame height, and at most three
    times as wide as tall) of similar height (within 0.6-1.6 times their
    median), lying on one to three rows. The letters' box is at most
    `max_height` tall and `min_width` wide or more, and its left and right
    margins in the frame differ by at most `symmetry` of the width. Crowds,
    ad boards and pitch lines break into pieces too, but not into a compact,
    symmetric block of even letters; whatever else is steady around the card
    is ignored.
    """
    if steady.sum() < min_share * width * height:
        return None
    count, _, stats, centroids = cv2.connectedComponentsWithStats(np.ascontiguousarray(steady, np.uint8), connectivity=8)
    low, high = letter_height[0] * height, letter_height[1] * height
    pieces = [i for i in range(1, count) if low <= stats[i, cv2.CC_STAT_HEIGHT] <= high
              and stats[i, cv2.CC_STAT_WIDTH] <= 3 * stats[i, cv2.CC_STAT_HEIGHT]]
    if len(pieces) < min_letters:
        return None
    median = float(np.median(stats[pieces, cv2.CC_STAT_HEIGHT]))
    pieces = [i for i in pieces if .6 * median <= stats[i, cv2.CC_STAT_HEIGHT] <= 1.6 * median]
    # Rows: letters whose vertical centres lie within half a letter of the
    # row's first (highest) one. Most letters must sit on 1-3 such rows; a
    # crowd's speckles spread over many.
    rows = []
    for i in sorted(pieces, key=lambda i: centroids[i][1]):
        if rows and centroids[i][1] - centroids[rows[-1][0]][1] <= .5 * median:
            rows[-1].append(i)
        else:
            rows.append([i])
    rows = [row for row in rows if len(row) >= 3]
    letters = [i for row in rows for i in row]
    if not 1 <= len(rows) <= 3 or len(letters) < max(min_letters, .6 * len(pieces)):
        return None
    x0 = int(stats[letters, cv2.CC_STAT_LEFT].min())
    y0 = int(stats[letters, cv2.CC_STAT_TOP].min())
    x1 = int((stats[letters, cv2.CC_STAT_LEFT] + stats[letters, cv2.CC_STAT_WIDTH]).max())
    y1 = int((stats[letters, cv2.CC_STAT_TOP] + stats[letters, cv2.CC_STAT_HEIGHT]).max())
    zx = zone_box(width, height, TITLE_ZONE)[0]
    left, right = zx + x0, width - (zx + x1)
    if y1 - y0 > max_height * height or x1 - x0 < min_width * width or abs(left - right) > symmetry * width:
        return None
    return x0, y0, x1, y1


class _TitleRun:
    def __init__(self, start, shape):
        self.start, self.end, self.hits, self.box = start, start, np.zeros(shape, bool), None

    def overlaps(self, box):
        x0, y0, x1, y1 = self.box
        return min(x1, box[2]) > max(x0, box[0]) and min(y1, box[3]) > max(y0, box[1])

    def add(self, index, steady, box):
        self.end = index
        x0, y0, x1, y1 = box
        self.hits[y0:y1, x0:x1] |= steady[y0:y1, x0:x1]
        self.box = box if self.box is None else (min(self.box[0], x0), min(self.box[1], y0),
                                                  max(self.box[2], x1), max(self.box[3], y1))


class TitleFinder:
    """Incremental title-card finder: `push()` one TITLE_ZONE stroke mask per frame, then `events()`.

    Frames whose steady strokes hold a title card (`title_box`) and whose
    boxes overlap, at most `max_gap` frames apart, form a run; runs of at
    least `min_frames` are title events. The mask is every stroke inside the
    card's box seen steady in any frame of the run, since the card is
    steady only around the middle of its fades.
    """

    def __init__(self, width, height, steady_frames=8, max_gap=6, min_frames=15):
        self.width, self.height = width, height
        self.steady_frames, self.max_gap, self.min_frames = steady_frames, max_gap, min_frames
        self.recent, self.runs, self.run, self.index = [], [], None, -1

    def push(self, mask):
        self.index += 1
        self.recent = (self.recent + [mask])[-self.steady_frames:]
        if len(self.recent) < self.steady_frames:
            return
        steady = np.logical_and.reduce(self.recent)
        box = title_box(steady, self.width, self.height)
        if box is None:
            return
        first = self.index - self.steady_frames + 1
        if self.run is None or first - self.run.end > self.max_gap or not self.run.overlaps(box):
            self.run = _TitleRun(first, mask.shape)
            self.runs.append(self.run)
        self.run.add(self.index, steady, box)

    def events(self):
        return [Caption(run.start, run.end, run.hits, title=True, box=run.box)
                for run in self.runs if run.end - run.start + 1 >= self.min_frames]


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

    def mask(run):
        return run.hits >= max(1, min_share * run.count)

    events = []
    for run in runs:
        if LEFT_MARGIN[0] <= run.left <= LEFT_MARGIN[1] or \
                sum(abs(other.left - run.left) <= MARGIN_TOLERANCE for other in runs) >= min_repeats:
            events.append(Caption(run.start, run.end, mask(run)))
        elif text_like(mask(run), height):
            events.append(Caption(run.start, run.end, mask(run), box=one_off_box(mask(run))))
    return sorted(events, key=lambda event: event.start)


def one_off_box(mask, up=2.5, right=.6):
    """Box (zone pixels) to fill for a one-off caption: its white text and room for a line above.

    A broadcaster's lower third may print the name in a tinted colour above
    a white line ("Clarence Seedorf", pale gold, over "Real Madrid"), so only
    the white line is found. The box reaches `up` times the found text's
    height above it and `right` of its width further right, where a longer
    name line would end.
    """
    ys, xs = np.nonzero(mask)
    zh, zw = mask.shape
    x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    return (int(x0), int(max(0, y0 - up * (y1 - y0))), int(min(zw, x1 + right * (x1 - x0))), int(y1))


def find_captions(frames, titles=True, **options):
    """Caption and title-card events of a clip, from an iterable of BGR frames, sorted by start."""
    size, finder = [], []

    def masks():
        for frame in frames:
            if not size:
                size.extend(frame.shape[1::-1])
                if titles:
                    finder.append(TitleFinder(*size))
            if finder:
                finder[0].push(strokes(frame, TITLE_ZONE))
            yield strokes(frame)

    stroke_masks = masks()
    first = next(stroke_masks, None)
    if first is None:
        return []

    def chained():
        yield first
        yield from stroke_masks

    events = caption_events(chained(), size[0], size[1], **options)
    if finder:
        events = sorted(events + finder[0].events(), key=lambda event: event.start)
    return events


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
    """Hides caption and title-card events frame by frame, fades included.

    Captions, measured on the compilation: the text starts fading in about 4
    frames (0.16 s) before it is steady enough to detect, and blurs out over
    the last frame of the event and the 3 after it. The blur spreads the
    text, so from `blur` seconds before the end the mask is dilated much
    wider. Title cards fade in and out over about 0.6 s around a short steady
    part without blurring, so they are hidden `title_margin` seconds either
    side with the tight mask.
    """

    def __init__(self, events, width, height, fps, before=.25, after=.2, blur=.1, title_margin=.7):
        self.events = events
        self.size = width, height
        self.box = zone_box(width, height)
        self.before, self.after, self.blur = (int(round(seconds * fps)) for seconds in (before, after, blur))
        self.title_margin = int(round(title_margin * fps))
        scale = height / 1080
        # 14 px at 1080p closes the gaps between letters and words of the
        # 2026 captions; at 6 px the filled letter shapes could still be read.
        self.tight = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(14 * scale) + 1,) * 2)
        self.wide = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(36 * scale) + 1,) * 2)
        # Title cards' letters are about twice the captions' size.
        self.title = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(24 * scale) + 1,) * 2)
        self.ring = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(10 * scale) + 1,) * 2)
        self.sigma = 12 * scale
        self._cache = {}

    def active(self, index):
        """(event number, fading) for the events to hide at frame `index`.

        A title card is `fading` outside its steady part: it may still be
        moving with a wipe or growing as it fades, so its whole box is filled.
        """
        for number, event in enumerate(self.events):
            if event.title:
                if event.start - self.title_margin <= index <= event.end + self.title_margin:
                    yield number, not event.start <= index <= event.end
            elif event.start - self.before <= index <= event.end + self.after:
                yield number, index >= event.end - self.blur

    def _grown(self, number, fading):
        key = (number, fading)
        if key not in self._cache:
            event = self.events[number]
            if event.box is not None and (fading or not event.title):
                x0, y0, x1, y1 = event.box
                box = np.zeros(event.mask.shape, np.uint8)
                box[y0:y1, x0:x1] = 1
                grown = cv2.dilate(box, self.tight)
            else:
                kernel = (self.title if event.title else self.wide if fading else self.tight)
                grown = cv2.dilate(event.mask.astype(np.uint8), kernel)
            self._cache[key] = grown.astype(bool)
        return self._cache[key]

    def mask(self, index):
        """Caption-zone-sized bool mask of the captions (not title cards) to fill at frame `index`, or None."""
        masks = [self._grown(n, f) for n, f in self.active(index) if not self.events[n].title]
        return np.logical_or.reduce(masks) if masks else None

    def frame_mask(self, index):
        """Frame-sized bool mask of everything to fill at frame `index`, or None."""
        active = list(self.active(index))
        if not active:
            return None
        width, height = self.size
        out = np.zeros((height, width), bool)
        for number, fading in active:
            x0, y0, x1, y1 = zone_box(width, height, self.events[number].zone)
            out[y0:y1, x0:x1] |= self._grown(number, fading)
        return out

    def __call__(self, frame, index):
        full = self.frame_mask(index)
        if full is None:
            return frame
        ys, xs = np.nonzero(full)
        if not len(ys):
            return frame
        pad = int(3 * self.sigma) + self.ring.shape[0]
        px0, py0 = max(0, xs.min() - pad), max(0, ys.min() - pad)
        px1, py1 = min(frame.shape[1], xs.max() + 1 + pad), min(frame.shape[0], ys.max() + 1 + pad)
        region = full[py0:py1, px0:px1].astype(np.uint8)
        known = cv2.dilate(region, self.ring) == 0
        out = frame.copy()
        out[py0:py1, px0:px1] = fill(frame[py0:py1, px0:px1], region.astype(bool), self.sigma, known)
        return out
