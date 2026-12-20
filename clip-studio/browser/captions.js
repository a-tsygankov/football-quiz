// Burned-in caption and title-card detection and hiding masks, ported from video-filters/captions.py.
// Runs at analysis scale (short edge at most 540 px); the fill itself runs on the GPU.

import { roundEven } from './night.js';

const ZONE = [0.04, 0.74, 0.8, 0.97];
export const TITLE_ZONE = [0.05, 0.1, 0.95, 0.74];
const LEFT_MARGIN = [0.095, 0.115];
const LEFT_RANGE = [0.05, 0.4];
const MARGIN_TOLERANCE = 0.012;

export const analysisScale = (height) => Math.min(1, 540 / height);
export function zoneBox(width, height, zone = ZONE) {
  const [x0, y0, x1, y1] = zone;
  return [Math.floor(x0 * width), Math.floor(y0 * height), Math.floor(x1 * width), Math.floor(y1 * height)];
}

/**
 * Separable min or max over a rectangle, ignoring pixels outside the image (OpenCV morphology
 * borders). Van Herk/Gil-Werman: three comparisons per pixel whatever the size.
 */
function morph(src, w, h, size, max) {
  const r = size >> 1, k = 2 * r + 1, pad = max ? 0 : 255;
  const longest = Math.max(w, h) + 2 * r + k, line = new Uint8Array(longest), g = new Uint8Array(longest), hh = new Uint8Array(longest);
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  const pass = (from, to, n, count, step, stride) => {
    const len = Math.ceil((n + 2 * r) / k) * k;
    for (let c = 0; c < count; c++) {
      const base = c * stride;
      line.fill(pad, 0, len);
      for (let i = 0; i < n; i++) line[i + r] = from[base + i * step];
      for (let b = 0; b < len; b += k) {
        g[b] = line[b];
        for (let i = b + 1; i < b + k; i++) { const v = line[i], p = g[i - 1]; g[i] = max ? (v > p ? v : p) : (v < p ? v : p); }
        hh[b + k - 1] = line[b + k - 1];
        for (let i = b + k - 2; i >= b; i--) { const v = line[i], p = hh[i + 1]; hh[i] = max ? (v > p ? v : p) : (v < p ? v : p); }
      }
      for (let i = 0; i < n; i++) { const a = hh[i], b = g[i + k - 1]; to[base + i * step] = max ? (a > b ? a : b) : (a < b ? a : b); }
    }
  };
  pass(src, tmp, w, h, 1, w);
  pass(tmp, out, h, w, w, 1);
  return out;
}

/**
 * White text strokes in a zone, from RGBA pixels whose R is gray and G is saturation. The top-hat
 * is 21 px at 1080p for captions and 41 px (`title`) for title cards' larger, thicker letters.
 */
export function strokes(zone, zw, zh, frameHeight, title = false) {
  const n = zw * zh, gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = zone[4 * i];
  const size = Math.max(3, roundEven(((title ? 41 : 21) * frameHeight) / 1080) | 1);
  const opened = morph(morph(gray, zw, zh, size, false), zw, zh, size, true);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = gray[i] - opened[i] > 60 && gray[i] > 170 && zone[4 * i + 1] < 60 ? 1 : 0;
  return mask;
}

function captionLeft(steady, zw, zh, width, height, minShare = 0.0015, strayShare = 0.02) {
  const x0 = zoneBox(width, height)[0];
  let total = 0;
  for (let i = 0; i < steady.length; i++) total += steady[i];
  if (total < minShare * width * height) return null;
  const counts = new Uint32Array(zw), floor = Math.max(3, Math.floor(height / 200));
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) counts[x] += steady[y * zw + x];
  let sum = 0;
  for (let x = 0; x < zw; x++) { if (counts[x] < floor) counts[x] = 0; sum += counts[x]; }
  if (!sum) return null;
  let first = 0, acc = 0;
  for (; first < zw; first++) { acc += counts[first]; if (acc > strayShare * sum) break; }
  const left = (first + x0) / width;
  return left >= LEFT_RANGE[0] && left <= LEFT_RANGE[1] ? left : null;
}

/**
 * captions.text_like: many letter-sized pieces (8-connected) holding most of the strokes, which a
 * still pitch line, an ad board edge or a logo is not.
 */
export function textLike(mask, w, h, frameHeight, minLetters = 5, minShare = 0.5) {
  let total = 0;
  for (let i = 0; i < mask.length; i++) total += mask[i] ? 1 : 0;
  if (!total) return false;
  const low = Math.max(3, 0.012 * frameHeight), high = 0.2 * frameHeight;
  let letters = 0, letterArea = 0;
  for (const c of components(mask, w, h))
    if (c.height >= low && c.height <= high && c.width <= 3 * c.height) { letters++; letterArea += c.area; }
  return letters >= minLetters && letterArea >= minShare * total;
}

/** 8-connected components of a binary w*h mask: {left, top, width, height, area, cy} each. */
function components(mask, w, h) {
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), out = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0, area = 0, sumY = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const p = stack[--top], x = p % w, y = (p - x) / w;
      area++; sumY += y;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack[top++] = q; }
      }
    }
    out.push({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1, area, cy: sumY / area });
  }
  return out;
}

const medianOf = (values) => {
  const s = [...values].sort((a, b) => a - b), k = s.length;
  return k % 2 ? s[k >> 1] : (s[k / 2 - 1] + s[k / 2]) / 2;
};

/**
 * captions.title_box: [x0, y0, x1, y1] (zone pixels) of a centred title card in steady TITLE_ZONE
 * strokes, or null. At least `minLetters` letter-sized pieces of even height on 1-3 rows, holding
 * most of the letter-sized pieces, in a compact block whose left and right margins match.
 */
export function titleBox(steady, zw, zh, width, height, { minShare = 0.002, minLetters = 6, letterHeight = [0.035, 0.16],
  maxHeight = 0.35, minWidth = 0.2, symmetry = 0.08 } = {}) {
  let total = 0;
  for (let i = 0; i < steady.length; i++) total += steady[i] ? 1 : 0;
  if (total < minShare * width * height) return null;
  const low = letterHeight[0] * height, high = letterHeight[1] * height;
  let pieces = components(steady, zw, zh).filter((c) => c.height >= low && c.height <= high && c.width <= 3 * c.height);
  if (pieces.length < minLetters) return null;
  const median = medianOf(pieces.map((c) => c.height));
  pieces = pieces.filter((c) => c.height >= 0.6 * median && c.height <= 1.6 * median);
  let rows = [];
  for (const c of [...pieces].sort((a, b) => a.cy - b.cy)) {
    const row = rows[rows.length - 1];
    if (row && c.cy - row[0].cy <= 0.5 * median) row.push(c); else rows.push([c]);
  }
  rows = rows.filter((row) => row.length >= 3);
  const letters = rows.flat();
  if (rows.length < 1 || rows.length > 3 || letters.length < Math.max(minLetters, 0.6 * pieces.length)) return null;
  const x0 = Math.min(...letters.map((c) => c.left)), y0 = Math.min(...letters.map((c) => c.top));
  const x1 = Math.max(...letters.map((c) => c.left + c.width)), y1 = Math.max(...letters.map((c) => c.top + c.height));
  const zx = zoneBox(width, height, TITLE_ZONE)[0], left = zx + x0, right = width - (zx + x1);
  if (y1 - y0 > maxHeight * height || x1 - x0 < minWidth * width || Math.abs(left - right) > symmetry * width) return null;
  return [x0, y0, x1, y1];
}

/**
 * Incremental captions.TitleFinder: push one TITLE_ZONE stroke mask per frame, then call events().
 * Frames holding a title card whose boxes overlap, at most `maxGap` apart, form a run; the mask is
 * every stroke seen steady inside the card's box in any frame of the run.
 */
export class TitleFinder {
  constructor(width, height, { steadyFrames = 8, maxGap = 6, minFrames = 15 } = {}) {
    Object.assign(this, { width, height, steadyFrames, maxGap, minFrames });
    const [x0, y0, x1, y1] = zoneBox(width, height, TITLE_ZONE);
    this.zw = x1 - x0; this.zh = y1 - y0;
    this.recent = []; this.runs = []; this.run = null; this.index = -1;
  }

  push(mask) {
    const index = ++this.index;
    this.recent.push(mask);
    if (this.recent.length > this.steadyFrames) this.recent.shift();
    if (this.recent.length < this.steadyFrames) return;
    const steady = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) { let v = 1; for (const m of this.recent) v &= m[i]; steady[i] = v; }
    const box = titleBox(steady, this.zw, this.zh, this.width, this.height);
    if (!box) return;
    const first = index - this.steadyFrames + 1, r = this.run;
    const overlaps = r && Math.min(r.box[2], box[2]) > Math.max(r.box[0], box[0]) && Math.min(r.box[3], box[3]) > Math.max(r.box[1], box[1]);
    if (!r || first - r.end > this.maxGap || !overlaps) {
      this.run = { start: first, end: first, hits: new Uint8Array(mask.length), box: null };
      this.runs.push(this.run);
    }
    const run = this.run, [x0, y0, x1, y1] = box;
    run.end = index;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) run.hits[y * this.zw + x] |= steady[y * this.zw + x];
    run.box = run.box ? [Math.min(run.box[0], x0), Math.min(run.box[1], y0), Math.max(run.box[2], x1), Math.max(run.box[3], y1)] : box;
  }

  events() {
    return this.runs.filter((r) => r.end - r.start + 1 >= this.minFrames)
      .map((r) => ({ start: r.start, end: r.end, mask: r.hits, title: true, box: r.box }));
  }
}

/**
 * captions.one_off_box: zone-pixel box filled for a one-off caption, reaching `up` times its white
 * text's height above it and `right` of its width further right, for a tinted name line.
 */
function oneOffBox(mask, zw, zh, up = 2.5, right = 0.6) {
  let x0 = zw, y0 = zh, x1 = 0, y1 = 0;
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) if (mask[y * zw + x]) {
    if (x < x0) x0 = x; if (x + 1 > x1) x1 = x + 1; if (y < y0) y0 = y; if (y + 1 > y1) y1 = y + 1;
  }
  return [x0, Math.trunc(Math.max(0, y0 - up * (y1 - y0))), Math.trunc(Math.min(zw, x1 + right * (x1 - x0))), y1];
}

/** Incremental caption_events: push one stroke mask per frame, then call events(). */
export class CaptionFinder {
  constructor(width, height, { steadyFrames = 8, maxGap = 12, minFrames = 15, minShare = 1 / 3, minRepeats = 2 } = {}) {
    Object.assign(this, { width, height, steadyFrames, maxGap, minFrames, minShare, minRepeats });
    const [x0, y0, x1, y1] = zoneBox(width, height);
    this.zw = x1 - x0; this.zh = y1 - y0;
    this.recent = []; this.open = []; this.runs = []; this.index = -1;
  }

  push(mask) {
    const index = ++this.index;
    this.recent.push(mask);
    if (this.recent.length > this.steadyFrames) this.recent.shift();
    if (this.recent.length < this.steadyFrames) return;
    const first = index - this.steadyFrames + 1;
    this.runs.push(...this.open.filter((r) => first - r.end > this.maxGap));
    this.open = this.open.filter((r) => first - r.end <= this.maxGap);
    const steady = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) { let v = 1; for (const m of this.recent) v &= m[i]; steady[i] = v; }
    const left = captionLeft(steady, this.zw, this.zh, this.width, this.height);
    if (left === null) return;
    const median = (r) => { const s = [...r.lefts].sort((a, b) => a - b), k = s.length; return k % 2 ? s[k >> 1] : (s[k / 2 - 1] + s[k / 2]) / 2; };
    let run = this.open.find((r) => Math.abs(median(r) - left) <= MARGIN_TOLERANCE);
    if (!run) { run = { start: first, end: first, lefts: [], hits: new Uint16Array(mask.length), count: 0, median }; this.open.push(run); }
    run.end = index; run.lefts.push(left); run.count++;
    for (let i = 0; i < steady.length; i++) run.hits[i] += steady[i];
  }

  events() {
    const runs = [...this.runs, ...this.open].filter((r) => r.end - r.start + 1 >= this.minFrames);
    const lefts = runs.map((r) => r.median(r));
    const maskOf = (r) => {
      const need = Math.max(1, this.minShare * r.count), mask = new Uint8Array(r.hits.length);
      for (let i = 0; i < mask.length; i++) mask[i] = r.hits[i] >= need ? 1 : 0;
      return mask;
    };
    const events = [];
    runs.forEach((r, i) => {
      const mask = maskOf(r);
      if ((lefts[i] >= LEFT_MARGIN[0] && lefts[i] <= LEFT_MARGIN[1]) ||
        lefts.filter((l) => Math.abs(l - lefts[i]) <= MARGIN_TOLERANCE).length >= this.minRepeats) events.push({ start: r.start, end: r.end, mask });
      else if (textLike(mask, this.zw, this.zh, this.height))
        events.push({ start: r.start, end: r.end, mask, box: oneOffBox(mask, this.zw, this.zh) });
    });
    return events.sort((a, b) => a.start - b.start);
  }
}

/** Ellipse dilation (cv2.MORPH_ELLIPSE with a (2r+1)^2 kernel) of a binary w*h mask. */
export function dilateEllipse(src, w, h, r) {
  if (r <= 0) return src.slice();
  const out = new Uint8Array(w * h);
  // Per row: prefix sums give "any set pixel within dx" in O(1).
  const prefix = new Int32Array(w + 1);
  const rows = [];
  for (let dy = -r; dy <= r; dy++) rows.push([dy, Math.round(r * Math.sqrt(1 - (dy * dy) / (r * r)))]);
  for (let y = 0; y < h; y++) {
    prefix[0] = 0;
    for (let x = 0; x < w; x++) prefix[x + 1] = prefix[x] + src[y * w + x];
    if (!prefix[w]) continue;
    for (const [dy, dx] of rows) {
      const ty = y + dy;
      if (ty < 0 || ty >= h) continue;
      for (let x = 0; x < w; x++) if (!out[ty * w + x] && prefix[Math.min(w, x + dx + 1)] - prefix[Math.max(0, x - dx)] > 0) out[ty * w + x] = 1;
    }
  }
  return out;
}

/** Which masks to fill at each frame, in analysis pixels (captions.CaptionHider). */
export class CaptionHider {
  constructor(events, aw, ah, fps, { before = 0.25, after = 0.2, blur = 0.1, titleMargin = 0.7 } = {}) {
    this.events = events;
    this.aw = aw; this.ah = ah;
    this.box = zoneBox(aw, ah);
    [this.before, this.after, this.blur, this.titleMargin] = [before, after, blur, titleMargin].map((s) => roundEven(s * fps));
    const scale = ah / 1080;
    this.tight = Math.floor(14 * scale); this.wide = Math.floor(36 * scale); this.ring = Math.floor(10 * scale);
    this.title = Math.floor(24 * scale);
    this.sigma = 12 * scale;
    this.cache = new Map();
  }

  /** {origin, w, h, mask (RG: fill, known), sigma} for frame `index`, or null. */
  plan(index) {
    const active = [];
    this.events.forEach((e, n) => {
      // A title card outside its steady part may move with a wipe, so its whole box is filled.
      if (e.title) { if (e.start - this.titleMargin <= index && index <= e.end + this.titleMargin) active.push([n, index < e.start || index > e.end]); }
      else if (e.start - this.before <= index && index <= e.end + this.after) active.push([n, index >= e.end - this.blur]);
    });
    if (!active.length) return null;
    const key = active.map(([n, f]) => n + (f ? 'w' : 't')).join(',');
    if (this.cache.has(key)) return this.cache.get(key);
    const boxes = active.map(([n]) => zoneBox(this.aw, this.ah, this.events[n].title ? TITLE_ZONE : ZONE));
    const pad = Math.floor(3 * this.sigma);
    const px0 = Math.max(0, Math.min(...boxes.map((b) => b[0])) - pad), py0 = Math.max(0, Math.min(...boxes.map((b) => b[1])) - pad);
    const px1 = Math.min(this.aw, Math.max(...boxes.map((b) => b[2])) + pad), py1 = Math.min(this.ah, Math.max(...boxes.map((b) => b[3])) + pad);
    const w = px1 - px0, h = py1 - py0, region = new Uint8Array(w * h);
    active.forEach(([n, fading], i) => {
      const [x0, y0, x1, y1] = boxes[i], zw = x1 - x0, zh = y1 - y0;
      const e = this.events[n];
      let grown;
      if (e.box && (fading || !e.title)) {
        const rect = new Uint8Array(zw * zh), [bx0, by0, bx1, by1] = e.box;
        for (let y = by0; y < by1; y++) rect.fill(1, y * zw + bx0, y * zw + bx1);
        grown = dilateEllipse(rect, zw, zh, this.tight);
      } else grown = dilateEllipse(e.mask, zw, zh, e.title ? this.title : fading ? this.wide : this.tight);
      for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) if (grown[y * zw + x]) region[(y + y0 - py0) * w + x + x0 - px0] = 1;
    });
    const ring = dilateEllipse(region, w, h, this.ring);
    const mask = new Uint8Array(2 * w * h);
    for (let i = 0; i < w * h; i++) { mask[2 * i] = region[i] * 255; mask[2 * i + 1] = ring[i] ? 0 : 255; }
    const plan = { origin: [px0, py0], w, h, mask, sigma: this.sigma };
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, plan);
    return plan;
  }
}
