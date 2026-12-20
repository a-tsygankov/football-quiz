// Burned-in caption detection and hiding masks, ported from video-filters/captions.py.
// Runs at analysis scale (short edge at most 540 px); the fill itself runs on the GPU.

import { roundEven } from './night.js';

const ZONE = [0.04, 0.74, 0.8, 0.94];
const LEFT_MARGIN = [0.095, 0.115];
const LEFT_RANGE = [0.05, 0.4];
const MARGIN_TOLERANCE = 0.012;

export const analysisScale = (height) => Math.min(1, 540 / height);
export function zoneBox(width, height) {
  const [x0, y0, x1, y1] = ZONE;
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

/** White text strokes in the caption zone, from RGBA pixels whose R is gray and G is saturation. */
export function strokes(zone, zw, zh, frameHeight) {
  const n = zw * zh, gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = zone[4 * i];
  const size = Math.max(3, roundEven((21 * frameHeight) / 1080) | 1);
  const opened = morph(morph(gray, zw, zh, size, false), zw, zh, size, true);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = gray[i] - opened[i] > 60 && gray[i] > 170 && zone[4 * i + 1] < 60 ? 1 : 0;
  return mask;
}

function captionLeft(steady, zw, zh, width, height, minShare = 0.0025, strayShare = 0.02) {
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
    const kept = runs.filter((r, i) => (lefts[i] >= LEFT_MARGIN[0] && lefts[i] <= LEFT_MARGIN[1]) ||
      lefts.filter((l) => Math.abs(l - lefts[i]) <= MARGIN_TOLERANCE).length >= this.minRepeats);
    return kept.map((r) => {
      const need = Math.max(1, this.minShare * r.count), mask = new Uint8Array(r.hits.length);
      for (let i = 0; i < mask.length; i++) mask[i] = r.hits[i] >= need ? 1 : 0;
      return { start: r.start, end: r.end, mask };
    }).sort((a, b) => a.start - b.start);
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
  constructor(events, aw, ah, fps, { before = 0.25, after = 0.2, blur = 0.1 } = {}) {
    this.events = events;
    this.aw = aw; this.ah = ah;
    this.box = zoneBox(aw, ah);
    [this.before, this.after, this.blur] = [before, after, blur].map((s) => roundEven(s * fps));
    const scale = ah / 1080;
    this.tight = Math.floor(14 * scale); this.wide = Math.floor(36 * scale); this.ring = Math.floor(10 * scale);
    this.sigma = 12 * scale;
    this.cache = new Map();
  }

  /** {origin, w, h, mask (RG: fill, known), sigma} for frame `index`, or null. */
  plan(index) {
    const active = [];
    this.events.forEach((e, n) => { if (e.start - this.before <= index && index <= e.end + this.after) active.push([n, index >= e.end - this.blur]); });
    if (!active.length) return null;
    const key = active.map(([n, f]) => n + (f ? 'w' : 't')).join(',');
    if (this.cache.has(key)) return this.cache.get(key);
    const [x0, y0, x1, y1] = this.box, zw = x1 - x0, zh = y1 - y0;
    const pad = Math.floor(3 * this.sigma);
    const px0 = Math.max(0, x0 - pad), py0 = Math.max(0, y0 - pad), px1 = Math.min(this.aw, x1 + pad), py1 = Math.min(this.ah, y1 + pad);
    const w = px1 - px0, h = py1 - py0, region = new Uint8Array(w * h);
    for (const [n, fading] of active) {
      const grown = dilateEllipse(this.events[n].mask, zw, zh, fading ? this.wide : this.tight);
      for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) if (grown[y * zw + x]) region[(y + y0 - py0) * w + x + x0 - px0] = 1;
    }
    const ring = dilateEllipse(region, w, h, this.ring);
    const mask = new Uint8Array(2 * w * h);
    for (let i = 0; i < w * h; i++) { mask[2 * i] = region[i] * 255; mask[2 * i + 1] = ring[i] ? 0 : 255; }
    const plan = { origin: [px0, py0], w, h, mask, sigma: this.sigma };
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, plan);
    return plan;
  }
}
