"""Render football clips as two-tone team silhouettes.

Each video in an input folder becomes a silent MP4. Every player is drawn as
one solid shape, white for one team and black for the other, on a heavily
blurred, low-contrast version of the frame (or flat gray with
`--background gray`). The ball is drawn as a small white disc. Kit colours are
learned separately for each video, so no clip-specific coordinates or colour
thresholds are needed.

Pass 1 samples frames, measures shirt colour for every person standing on
the pitch, and clusters those measurements into two teams. The lighter kit
becomes white. Pass 2 tracks people through the video, votes on each
track's team so that it does not flicker, and draws the silhouettes.

    .venv/Scripts/python silhouettes.py <input-folder> <output-folder>
"""
import argparse
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v"}
PERSON, BALL = 0, 32  # COCO classes
WHITE, BLACK, GRAY = 255, 0, 128


# --- Pure image logic (unit tested) -----------------------------------------

def grass_mask(frame):
    """True where a BGR pixel looks like pitch grass."""
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    return cv2.inRange(hsv, (32, 40, 30), (95, 255, 255)) > 0


def kit_feature(frame, mask, box, min_pixels=12):
    """Mean Lab colour of the shirt area of one person, or None.

    The shirt is the 12-50 % band of the person's height. The mask is eroded
    first so that grass at the outline barely contributes. Grass pixels are
    not filtered by colour, because green, lime or cyan kits would be thrown
    away with them. The mean (not the median) keeps striped shirts at one
    consistent average colour. Small or occluded people fall back to the
    whole mask.
    """
    x1, y1, x2, y2 = box
    height = y2 - y1
    rows = np.arange(mask.shape[0])[:, None]
    torso = (rows >= y1 + .12 * height) & (rows <= y1 + .5 * height)
    size = max(1, int(min(x2 - x1, height) / 12)) * 2 + 1
    eroded = cv2.erode(mask.astype(np.uint8), np.ones((size, size), np.uint8)) > 0
    for region in (eroded & torso, mask & torso, mask):
        if np.count_nonzero(region) >= min_pixels:
            pixels = frame[region].reshape(-1, 1, 3).astype(np.float32) / 255
            return cv2.cvtColor(pixels, cv2.COLOR_BGR2Lab).reshape(-1, 3).mean(axis=0)
    return None


def _kmeans(features, k):
    cv2.setRNGSeed(0)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 100, .1)
    _, labels, centers = cv2.kmeans(features, k, None, criteria, 10, cv2.KMEANS_PP_CENTERS)
    return labels.ravel(), centers


def fit_teams(features, outlier_share=.22):
    """Two kit-colour centres from Lab samples, the lighter kit first.

    Referees and goalkeepers wear a third colour. Three clusters are tried
    first: when the smallest holds under `outlier_share` of the samples it is
    treated as officials/keepers and dropped. Otherwise two clusters are used.
    """
    features = np.asarray(features, np.float32)
    if len(features) < 4:
        raise ValueError(f"need at least 4 kit samples to find two teams, got {len(features)}")
    centers = None
    if len(features) >= 12:
        labels, three = _kmeans(features, 3)
        counts = np.bincount(labels, minlength=3)
        if counts.min() < outlier_share * len(features):
            centers = three[np.argsort(counts)[1:]]
    if centers is None:
        centers = _kmeans(features, 2)[1]
    return centers[np.argsort(-centers[:, 0])]


def nearest_team(feature, centers):
    return int(np.argmin(np.linalg.norm(centers - feature, axis=1)))


class Votes:
    """Majority vote per tracked person over two outcomes (team 0/1, or off/on pitch)."""

    def __init__(self):
        self.votes = defaultdict(lambda: np.zeros(2))

    def add(self, track_id, team):
        if track_id is not None:
            self.votes[track_id][team] += 1

    def team(self, track_id):
        if track_id is None or track_id not in self.votes:
            return None
        return int(np.argmax(self.votes[track_id]))


def box_iou(a, b):
    """Pairwise IoU of (N, 4) and (M, 4) xyxy boxes."""
    a, b = np.asarray(a, float).reshape(-1, 4), np.asarray(b, float).reshape(-1, 4)
    left, top = np.maximum(a[:, None, 0], b[None, :, 0]), np.maximum(a[:, None, 1], b[None, :, 1])
    right, bottom = np.minimum(a[:, None, 2], b[None, :, 2]), np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(right - left, 0, None) * np.clip(bottom - top, 0, None)
    area = lambda x: (x[:, 2] - x[:, 0]) * (x[:, 3] - x[:, 1])
    return inter / (area(a)[:, None] + area(b)[None, :] - inter + 1e-9)


def box_center(box):
    return np.array([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])


class IoUTracker:
    """Greedy IoU matching against motion-predicted boxes, never dropping a detection.

    Every detection gets an id: the id of a recent track whose predicted box
    (last box plus velocity times frames since its last update) overlaps
    enough, otherwise a new one. Tracks missed for more than `max_age` frames
    are forgotten. `coasting` lists established tracks missed this frame, so
    their players can still be drawn through a detector dropout, and `follow`
    moves such a track along with the picture.
    """

    def __init__(self, min_iou=.3, max_age=20):
        self.min_iou, self.max_age = min_iou, max_age
        self.reset()

    def reset(self):
        self.tracks, self.next_id, self.frame = {}, 0, -1

    def predicted(self, track_id):
        track = self.tracks[track_id]
        return track["box"] + track["velocity"] * (self.frame - track["updated"])

    def update(self, boxes):
        self.frame += 1
        boxes = [np.asarray(box, float) for box in boxes]
        ids = [None] * len(boxes)
        live = list(self.tracks)
        if live and boxes:
            iou = box_iou(boxes, [self.predicted(t) for t in live])
            used = set()
            for flat in np.argsort(-iou, axis=None):
                i, j = divmod(int(flat), len(live))
                if iou[i, j] < self.min_iou:
                    break
                if ids[i] is None and j not in used:
                    ids[i] = live[j]
                    used.add(j)
        matched = set(ids)
        for track_id, track in self.tracks.items():
            if track_id not in matched:
                track["missed"] += 1
        for i, box in enumerate(boxes):
            if ids[i] is None:
                ids[i], self.next_id = self.next_id, self.next_id + 1
                self.tracks[ids[i]] = {"box": box, "velocity": np.zeros(4), "updated": self.frame,
                                       "missed": 0, "hits": 1}
                continue
            track = self.tracks[ids[i]]
            step = (box - track["box"]) / (self.frame - track["updated"])
            track.update(box=box, velocity=.5 * track["velocity"] + .5 * step, updated=self.frame,
                         missed=0, hits=track["hits"] + 1)
        self.tracks = {k: v for k, v in self.tracks.items() if v["missed"] <= self.max_age}
        return ids

    def coasting(self, max_gap=15, min_hits=3):
        """(id, predicted box) of established tracks missed for 1..max_gap frames."""
        return [(t, self.predicted(t)) for t, track in self.tracks.items()
                if 0 < track["missed"] <= max_gap and track["hits"] >= min_hits]

    def follow(self, track_id, box):
        """Move a coasting track to where the picture says it went, keeping its velocity."""
        self.tracks[track_id].update(box=np.asarray(box, float), updated=self.frame)


def place(soft, x0, y0, shape):
    """Paste a crop whose top-left corner is (x0, y0) into a zero array of `shape`."""
    full = np.zeros(shape, soft.dtype)
    h, w = soft.shape
    top, left = max(0, y0), max(0, x0)
    bottom, right = min(shape[0], y0 + h), min(shape[1], x0 + w)
    if bottom > top and right > left:
        full[top:bottom, left:right] = soft[top - y0:bottom - y0, left - x0:right - x0]
    return full


def flow_field(previous_gray, gray, dis, scale):
    """Backward optical flow: for each pixel of `gray`, the offset to the same point in `previous_gray`."""
    if scale != 1:
        size = (round(gray.shape[1] * scale), round(gray.shape[0] * scale))
        previous_gray = cv2.resize(previous_gray, size, interpolation=cv2.INTER_AREA)
        gray = cv2.resize(gray, size, interpolation=cv2.INTER_AREA)
    flow = dis.calc(gray, previous_gray, None)
    if scale != 1:
        flow = cv2.resize(flow, (round(flow.shape[1] / scale), round(flow.shape[0] / scale))) / scale
    return flow


class ShapeMemory:
    """Per-track silhouettes smoothed over time.

    Each track keeps an exponential moving average of its mask and its last
    drawn shape, stored as crops around the player. Before blending, both are
    warped to the current frame with backward optical flow, so the player's
    running and limb movement are followed and only outline noise is
    averaged. Without flow (first frame of a shot, or in tests) they are
    moved by the box-centre displacement instead. The average is lightly
    blurred and thresholded with hysteresis: a pixel turns on at 0.5 but only
    turns off below 0.3. Edge pixels that flip every frame settle and
    single-frame specks are blurred away.

    A track the detector misses is carried along the flow (`held`), so a
    player stays on screen and keeps moving through dropouts.
    """

    def __init__(self, weight=.4, on=.5, off=.3, pad=8):
        self.weight, self.on, self.off, self.pad = weight, on, off, pad
        self.shapes = {}

    def reset(self):
        self.shapes = {}

    @staticmethod
    def _warp(previous, x0, y0, x1, y1, flow, shift):
        """Previous soft and solid crops resampled onto the window [y0:y1, x0:x1]."""
        gx, gy = np.meshgrid(np.arange(x0, x1, dtype=np.float32), np.arange(y0, y1, dtype=np.float32))
        if flow is not None:
            gx, gy = gx + flow[y0:y1, x0:x1, 0], gy + flow[y0:y1, x0:x1, 1]
        else:
            gx, gy = gx - shift[0], gy - shift[1]
        mx, my = (gx - previous["x0"]).astype(np.float32), (gy - previous["y0"]).astype(np.float32)
        soft = cv2.remap(previous["soft"], mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        solid = cv2.remap(previous["solid"].astype(np.uint8), mx, my, cv2.INTER_NEAREST,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=0) > 0
        return soft, solid

    def observe(self, track_id, mask, box, team, flow=None):
        frame_shape = mask.shape
        height = box[3] - box[1]
        pad = self.pad + int(.1 * height)
        x0, y0 = max(0, int(box[0]) - pad), max(0, int(box[1]) - pad)
        x1, y1 = min(frame_shape[1], int(np.ceil(box[2])) + pad), min(frame_shape[0], int(np.ceil(box[3])) + pad)
        soft = mask[y0:y1, x0:x1].astype(np.float32)
        was_on = np.zeros(soft.shape, bool)
        previous = self.shapes.get(track_id)
        if previous is not None and soft.size:
            shift = box_center(box) - box_center(previous["box"])
            warped, was_on = self._warp(previous, x0, y0, x1, y1, flow, shift)
            soft = self.weight * soft + (1 - self.weight) * warped
        solid = self._threshold(soft, was_on, height)
        self.shapes[track_id] = {"soft": soft, "solid": solid, "x0": x0, "y0": y0,
                                 "box": np.asarray(box, float), "team": team}
        return place(solid, x0, y0, frame_shape)

    def held(self, track_id, box, frame_shape, flow=None):
        """(mask, box, team) for a missed track, its last shape carried to this frame.

        With flow, the shape moves by the median flow under it, and `box` (the
        tracker's prediction) is ignored; the returned box is where the shape
        went. Without flow it is moved to the predicted `box`.
        """
        previous = self.shapes.get(track_id)
        if previous is None or not previous["solid"].any():
            return None
        if flow is not None:
            ys, xs = np.nonzero(previous["solid"])
            ys = np.clip(ys + previous["y0"], 0, frame_shape[0] - 1)
            xs = np.clip(xs + previous["x0"], 0, frame_shape[1] - 1)
            back = np.median(flow[ys, xs], axis=0)  # current point -> previous point
            box = previous["box"] - np.tile(back, 2)
        shift = box_center(box) - box_center(previous["box"])
        h, w = previous["soft"].shape
        x0, y0 = max(0, int(round(previous["x0"] + shift[0]))), max(0, int(round(previous["y0"] + shift[1])))
        x1, y1 = min(frame_shape[1], x0 + w), min(frame_shape[0], y0 + h)
        if x1 <= x0 or y1 <= y0:
            return None
        soft, solid = self._warp(previous, x0, y0, x1, y1, flow, shift)
        if not solid.any():
            return None
        self.shapes[track_id] = {**previous, "soft": soft, "solid": solid, "x0": x0, "y0": y0,
                                 "box": np.asarray(box, float)}
        return place(solid, x0, y0, frame_shape), box, previous["team"]

    def prune(self, live_ids):
        self.shapes = {k: v for k, v in self.shapes.items() if k in live_ids}

    def _threshold(self, soft, was_on, height):
        if soft.size == 0:
            return np.zeros(soft.shape, bool)
        smooth = cv2.GaussianBlur(soft, (0, 0), max(.8, height / 80))
        return clean_mask((smooth >= self.on) | (was_on & (smooth > self.off)), height)


def ball_on_grass(box, grass, min_grass=.3):
    """Whether the ring around a ball box is mostly grass.

    Rejects logos, crowd and advertising that the detector takes for a ball.
    """
    x1, y1, x2, y2 = box
    size = max(x2 - x1, y2 - y1, 4)
    top, bottom = int(max(0, y1 - size)), int(min(grass.shape[0], y2 + size))
    left, right = int(max(0, x1 - size)), int(min(grass.shape[1], x2 + size))
    ring = np.ones((bottom - top, right - left), bool)
    ring[int(y1) - top:int(np.ceil(y2)) - top, int(x1) - left:int(np.ceil(x2)) - left] = False
    return ring.any() and grass[top:bottom, left:right][ring].mean() >= min_grass


def ball_tracklets(candidates, start, end, link_gap=3):
    """Link per-frame ball candidates (cx, cy, size, conf) into tracklets.

    A candidate joins the nearest open tracklet whose last point is at most
    `link_gap` frames back and within a speed limit; otherwise it starts a
    new one. Each tracklet is a list of (frame, cx, cy, size, conf).
    """
    tracklets = []
    for t in range(start, end):
        extended = set()
        for cx, cy, size, conf in sorted(candidates[t], key=lambda c: -c[3]):
            best, best_distance = None, None
            for k, tracklet in enumerate(tracklets):
                last_t, lx, ly, last_size, _ = tracklet[-1]
                gap = t - last_t
                if k in extended or not 0 < gap <= link_gap:
                    continue
                distance = np.hypot(cx - lx, cy - ly)
                if distance <= max(20., 3 * max(size, last_size)) * gap and (best is None or distance < best_distance):
                    best, best_distance = k, distance
            if best is None:
                tracklets.append([(t, cx, cy, size, conf)])
                extended.add(len(tracklets) - 1)
            else:
                tracklets[best].append((t, cx, cy, size, conf))
                extended.add(best)
    return tracklets


def ball_trajectory(candidates, cuts=(), max_gap=25, min_conf=.3, extend=3):
    """Frame -> (cx, cy, radius) for the ball, built offline from weak per-frame candidates.

    Within each shot (cuts start new shots), candidates are linked into
    tracklets. Single-frame tracklets are dropped unless confident. The
    strongest tracklets (by summed confidence) are kept as long as their
    time spans do not overlap, so a false positive cannot interleave with the
    real ball. Gaps between kept points of up to `max_gap` frames are
    interpolated when the implied speed is plausible, and each run is
    extended by `extend` frames and lightly smoothed.
    """
    n = len(candidates)
    bounds = sorted({0, n, *[c for c in cuts if 0 < c < n]})
    track = {}
    for start, end in zip(bounds, bounds[1:]):
        tracklets = [tr for tr in ball_tracklets(candidates, start, end)
                     if len(tr) >= 2 or tr[0][4] >= min_conf]
        tracklets.sort(key=lambda tr: -sum(p[4] for p in tr))
        taken, points = [], []
        for tr in tracklets:
            first, last = tr[0][0], tr[-1][0]
            if any(first <= b and a <= last for a, b in taken):
                continue
            taken.append((first, last))
            points.extend(tr)
        points.sort()
        shot = {}
        for (t0, x0, y0, s0, _), (t1, x1, y1, s1, _) in zip(points, points[1:]):
            gap = t1 - t0
            plausible = np.hypot(x1 - x0, y1 - y0) <= max(40., 6 * max(s0, s1)) * gap
            for t in range(t0, t1 + 1 if gap <= max_gap and plausible else t0 + 1):
                f = (t - t0) / gap
                shot[t] = (x0 + f * (x1 - x0), y0 + f * (y1 - y0), (s0 + f * (s1 - s0)) / 2)
        if points:
            t, x, y, size, _ = points[-1]
            shot[t] = (x, y, size / 2)
        _extend_and_smooth(shot, start, end, extend)
        track.update(shot)
    return track


def _extend_and_smooth(shot, start, end, extend):
    """Hold each run of ball positions `extend` frames at both ends, then smooth it [1, 2, 1]."""
    runs, run = [], []
    for t in sorted(shot):
        if run and t != run[-1] + 1:
            runs.append(run)
            run = []
        run.append(t)
    if run:
        runs.append(run)
    for run in runs:
        for t in range(run[0] - 1, max(start, run[0] - extend) - 1, -1):
            shot.setdefault(t, shot[run[0]])
        for t in range(run[-1] + 1, min(end, run[-1] + extend + 1)):
            shot.setdefault(t, shot[run[-1]])
        values = np.array([shot[t] for t in run])
        if len(run) >= 3:
            values[1:-1, :2] = (values[:-2, :2] + 2 * values[1:-1, :2] + values[2:, :2]) / 4
        for t, value in zip(run, values):
            shot[t] = tuple(value)


def thumbnail(frame):
    return cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32)


def is_cut(previous, current, threshold=30):
    """Scene cut between two frame thumbnails (mean absolute difference)."""
    return previous is not None and float(np.abs(current - previous).mean()) > threshold


def on_pitch(mask, box, grass, min_grass=.25):
    """Whether a person stands on grass, judged from a band around the feet.

    Removes spectators, bench staff and people on advertising boards. A
    person whose feet are cut off by the frame edge is kept.
    """
    x1, y1, x2, y2 = box
    w, h = x2 - x1, y2 - y1
    top, bottom = int(max(0, y2 - .1 * h)), int(min(mask.shape[0], y2 + .15 * h))
    left, right = int(max(0, x1 - .25 * w)), int(min(mask.shape[1], x2 + .25 * w))
    band = ~mask[top:bottom, left:right]
    if bottom >= mask.shape[0] - 1 or not band.any():
        return True
    return grass[top:bottom, left:right][band].mean() >= min_grass


def clean_mask(mask, height):
    """Close small gaps between limbs and fill holes so the shape is solid."""
    size = max(3, int(height / 25) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size))
    closed = cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_CLOSE, kernel)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    filled = np.zeros_like(closed)
    cv2.drawContours(filled, contours, -1, 1, cv2.FILLED)
    return filled > 0


def background(frame, mode):
    """Flat gray, or a heavily blurred low-contrast version of the frame."""
    if mode == "gray":
        return np.full(frame.shape[:2], GRAY, np.uint8)
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, None, fx=.125, fy=.125, interpolation=cv2.INTER_AREA)
    soft = cv2.resize(cv2.GaussianBlur(small, (0, 0), 3), gray.shape[::-1], interpolation=cv2.INTER_LINEAR)
    # Keep the image near mid-gray so both white and black shapes stand out.
    return np.clip(GRAY + (soft.astype(np.float32) - GRAY) * .4, 0, 255).astype(np.uint8)


def render_frame(canvas, people, ball=None):
    """Draw (mask, box, team) silhouettes, farthest first, then the ball."""
    out = canvas.copy()
    for mask, _, team in sorted(people, key=lambda p: p[1][3]):
        out[mask] = WHITE if team == 0 else BLACK
    if ball is not None:
        draw_ball(out, ball)
    return out


def draw_ball(out, ball):
    """Draw a (cx, cy, radius) ball in place: a white disc with a dark outline."""
    if ball is not None:
        cx, cy, radius = ball
        center, radius = (int(round(cx)), int(round(cy))), max(3, int(round(radius)))
        cv2.circle(out, center, radius, WHITE, -1, cv2.LINE_AA)
        cv2.circle(out, center, radius, BLACK, max(1, radius // 4), cv2.LINE_AA)
    return out


# --- Video pipeline ----------------------------------------------------------

def detections(result, shape, person_conf=0., ball_conf=0.):
    """People as (mask, box, conf), and ball candidates as (box, conf)."""
    people, balls = [], []
    if result.boxes is None or len(result.boxes) == 0:
        return people, balls
    boxes = result.boxes.xyxy.cpu().numpy()
    classes = result.boxes.cls.cpu().numpy().astype(int)
    confs = result.boxes.conf.cpu().numpy()
    masks = result.masks.data.cpu().numpy() if result.masks is not None else None
    for i, (box, cls, conf) in enumerate(zip(boxes, classes, confs)):
        if cls == BALL and conf >= ball_conf:
            balls.append((box, float(conf)))
        elif cls == PERSON and conf >= person_conf and masks is not None:
            mask = masks[i]
            if mask.shape != shape:
                mask = cv2.resize(mask, shape[::-1], interpolation=cv2.INTER_LINEAR)
            people.append((mask > .5, box, float(conf)))
    return people, balls


def frames(path, step=1):
    capture = cv2.VideoCapture(str(path))
    index = 0
    try:
        while True:
            if index % step:
                if not capture.grab():
                    return
            else:
                ok, frame = capture.read()
                if not ok:
                    return
                yield index, frame
            index += 1
    finally:
        capture.release()


def keep(mask, box, grass, frame_height, min_height):
    return box[3] - box[1] >= min_height * frame_height and mask.any() and on_pitch(mask, box, grass)


def predict(model, frame, args, classes, conf=None):
    return model.predict(frame, classes=classes, conf=args.conf if conf is None else conf, imgsz=args.imgsz,
                         retina_masks=True, device=args.device, verbose=False)[0]


def learn_teams(model, path, total, args, confident=.25):
    """Pass 1: cluster shirt colours from evenly spaced frames.

    Only confident detections are used when there are enough of them, so
    false positives do not shift the kit colours.
    """
    samples = []
    step = max(1, total // args.sample_frames)
    for _, frame in frames(path, step):
        grass = grass_mask(frame)
        for mask, box, conf in detections(predict(model, frame, args, [PERSON]), frame.shape[:2])[0]:
            if keep(mask, box, grass, frame.shape[0], args.min_height):
                feature = kit_feature(frame, mask, box)
                if feature is not None:
                    samples.append((feature, conf))
    features = [f for f, conf in samples if conf >= confident]
    if len(features) < 20:
        features = [f for f, _ in samples]
    return fit_teams(features, args.officials_share), len(features)


def encoder(path, width, height, fps, crf, lossless=False):
    """FFmpeg writer fed with raw grayscale frames on stdin: H.264, or lossless FFV1 gray."""
    import imageio_ffmpeg
    if lossless:  # FFV1 gray round-trips pixel values exactly
        codec = ["-c:v", "ffv1", "-pix_fmt", "gray"]
    else:
        codec = ["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-crf", str(crf),
                 "-preset", "medium", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
    command = [
        imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{width}x{height}", "-r", f"{fps:.6f}", "-i", "-",
        *codec, "-an", str(path),
    ]
    return subprocess.Popen(command, stdin=subprocess.PIPE)


def render_video(path, out_path, args):
    from ultralytics import YOLO

    capture = cv2.VideoCapture(str(path))
    width, height = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH)), int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps, total = capture.get(cv2.CAP_PROP_FPS) or 25, int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
    capture.release()
    if args.imgsz is None:
        args = argparse.Namespace(**{**vars(args), "imgsz": 1280 if max(width, height) >= 1000 else 960})

    model = YOLO(args.model)
    centers, samples = learn_teams(model, path, total, args)
    if args.swap:
        centers = centers[::-1]
    print(f"  kits from {samples} samples: white team Lab {centers[0].round(1)}, black team Lab {centers[1].round(1)}")

    # Pass 2: players. Frames go to a lossless temporary file because the
    # ball is only placed once the whole clip has been seen.
    players_path = out_path.with_name(f".{out_path.stem}.players.mkv")
    ball_candidates, cuts, preview_sources = render_players(model, path, players_path, centers, args,
                                                            (width, height, fps, total))
    # Pass 3: ball path over the whole clip, then the final encode.
    ball = {} if args.no_ball else ball_trajectory(ball_candidates, cuts, max_gap=round(fps * args.ball_gap))
    print(f"  ball drawn in {len(ball)}/{total} frames (detected in "
          f"{sum(bool(c) for c in ball_candidates)})")
    writer = encoder(out_path, width, height, fps, args.crf)
    previews = []
    try:
        for index, frame in frames(players_path):
            out = draw_ball(np.ascontiguousarray(frame[:height, :width, 0]), ball.get(index))
            writer.stdin.write(out.tobytes())
            if index in preview_sources:
                previews.append(np.vstack([preview_sources[index], cv2.cvtColor(out, cv2.COLOR_GRAY2BGR)]))
    finally:
        writer.stdin.close()
        if writer.wait() != 0:
            raise RuntimeError(f"ffmpeg failed while writing {out_path}")
        players_path.unlink(missing_ok=True)
    if previews:
        sheet = np.hstack(previews)
        scale = min(1, 2400 / sheet.shape[1])
        cv2.imwrite(str(out_path.with_suffix(".jpg")), cv2.resize(sheet, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA))


def render_players(model, path, players_path, centers, args, video):
    """Draw every frame's player silhouettes; return ball candidates, cut frames and preview sources."""
    width, height, fps, total = video
    votes, pitch, tracker, shapes = Votes(), Votes(), IoUTracker(), ShapeMemory()
    ON_PITCH, OFF_PITCH = 0, 1  # a tied pitch vote keeps the player
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_FAST)
    flow_scale = min(1., 960 / max(width, height))
    ball_candidates, cuts, previous, previous_gray = [], [], None, None
    preview_at, preview_sources = {total // 4, total // 2, 3 * total // 4}, {}
    writer = encoder(players_path, width, height, fps, 0, lossless=True)
    try:
        for index, frame in frames(path):
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            current = thumbnail(frame)
            flow = None
            if is_cut(previous, current):
                # Ids restart, so nothing from the last shot can leak into this one.
                tracker.reset(), shapes.reset()
                votes, pitch = Votes(), Votes()
                cuts.append(index)
            elif previous_gray is not None:
                flow = flow_field(previous_gray, gray, dis, flow_scale)
            previous, previous_gray = current, gray
            grass = grass_mask(frame)
            # One low threshold for the call; people and ball are filtered separately.
            result = predict(model, frame, args, [PERSON, BALL], conf=min(args.conf, args.ball_conf))
            found, balls = detections(result, frame.shape[:2], args.conf, args.ball_conf)
            ball_candidates.append([(*box_center(box), max(box[2] - box[0], box[3] - box[1]), conf)
                                    for box, conf in sorted(balls, key=lambda b: -b[1])[:5]
                                    if ball_on_grass(box, grass, .2)])
            found = [(mask, box) for mask, box, _ in found
                     if box[3] - box[1] >= args.min_height * height and mask.any()]
            people = []
            for (mask, box), track_id in zip(found, tracker.update([box for _, box in found])):
                # Voting on "standing on grass" per track stops people near the
                # touchline from blinking in and out as single frames pass or fail.
                pitch.add(track_id, ON_PITCH if on_pitch(mask, box, grass) else OFF_PITCH)
                if pitch.team(track_id) == OFF_PITCH:
                    continue
                feature = kit_feature(frame, mask, box)
                if feature is not None:
                    votes.add(track_id, nearest_team(feature, centers))
                team = votes.team(track_id)
                if team is None:
                    if feature is None:
                        continue
                    team = nearest_team(feature, centers)
                people.append((shapes.observe(track_id, mask, box, team, flow), box, team))
            # Carry established players through detector dropouts along the image motion.
            for track_id, box in tracker.coasting(args.hold):
                if pitch.team(track_id) == OFF_PITCH:
                    continue
                held = shapes.held(track_id, box, frame.shape[:2], flow)
                if held is not None:
                    people.append(held)
                    tracker.follow(track_id, held[1])
            shapes.prune(tracker.tracks)
            writer.stdin.write(render_frame(background(frame, args.background), people).tobytes())
            if args.preview and index in preview_at:
                preview_sources[index] = frame
            if index % 100 == 0:
                print(f"  frame {index}/{total}", flush=True)
    finally:
        writer.stdin.close()
        if writer.wait() != 0:
            raise RuntimeError(f"ffmpeg failed while writing {players_path}")
    return ball_candidates, cuts, preview_sources


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("input", type=Path, help="folder of videos (or a single video file)")
    parser.add_argument("output", type=Path, help="folder for the silhouette MP4s")
    parser.add_argument("--background", choices=["blur", "gray"], default="blur",
                        help="a blurred low-contrast frame (default) or flat mid-gray")
    parser.add_argument("--model", default="yolo11x-seg.pt",
                        help="Ultralytics segmentation weights; yolo11s-seg.pt is about 4x faster but finds the ball less often")
    parser.add_argument("--imgsz", type=int, default=None, help="inference size; default 960, or 1280 for HD input")
    parser.add_argument("--conf", type=float, default=.1,
                        help="person detection confidence; low because blurred broadcast players often score 0.1-0.3")
    parser.add_argument("--ball-conf", type=float, default=.03,
                        help="weakest ball detection used as a candidate for the ball path")
    parser.add_argument("--ball-gap", type=float, default=1.,
                        help="longest gap in seconds between ball sightings that is filled by interpolation")
    parser.add_argument("--hold", type=int, default=15,
                        help="frames to keep drawing a player, carried along the image motion, after the detector loses them")
    parser.add_argument("--swap", action="store_true", help="draw the lighter-kit team black instead of white")
    parser.add_argument("--min-height", type=float, default=.015,
                        help="drop people shorter than this fraction of the frame height")
    parser.add_argument("--officials-share", type=float, default=.22,
                        help="a third kit cluster smaller than this share of samples is treated as "
                             "referees/keepers and ignored when learning the two team colours")
    parser.add_argument("--sample-frames", type=int, default=120, help="frames sampled to learn kit colours")
    parser.add_argument("--device", default=0, help="CUDA device index or 'cpu'")
    parser.add_argument("--crf", type=int, default=18, help="x264 quality (lower is better)")
    parser.add_argument("--no-ball", action="store_true", help="do not draw the ball")
    parser.add_argument("--preview", action="store_true", help="also write a source/output contact sheet JPG")
    parser.add_argument("--overwrite", action="store_true", help="re-render videos that already have output")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    if args.input.is_file():
        videos = [args.input]
    else:
        videos = sorted(p for p in args.input.iterdir() if p.suffix.lower() in VIDEO_EXTENSIONS)
    if not videos:
        sys.exit(f"no videos found in {args.input}")
    args.output.mkdir(parents=True, exist_ok=True)
    failed = []
    for path in videos:
        out_path = args.output / f"{path.stem}.mp4"
        if out_path.exists() and not args.overwrite:
            print(f"skip {path.name}: {out_path} exists")
            continue
        print(f"{path.name} -> {out_path}")
        try:
            render_video(path, out_path, args)
        except Exception as error:  # keep going through the rest of the folder
            print(f"  failed: {error}")
            failed.append(path.name)
    if failed:
        sys.exit(f"{len(failed)} of {len(videos)} videos failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
