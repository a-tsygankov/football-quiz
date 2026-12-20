// Night-pitch look, ported from video-filters/solarize.py and silhouettes.py.

const CURVE = [[0, 152], [15, 147], [30, 137], [40, 126], [50, 108], [55, 94], [60, 88], [65, 75], [70, 57],
  [75, 44], [80, 37], [85, 31], [90, 29], [95, 29], [100, 33], [105, 40], [110, 55], [115, 84],
  [120, 109], [125, 112], [130, 120], [140, 137], [150, 149], [165, 163], [180, 173], [195, 182],
  [210, 194], [225, 200], [240, 207], [255, 212]];
const BLUE_TINT = [[0, 8], [180, 7], [210, 3], [240, 1], [255, 2]];
export const NOTCH = 92;
export const ANALYSIS_W = 256, ANALYSIS_H = 144;

/** numpy.round: halves go to the even neighbour. */
export function roundEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r;
}

function interp(x, points) {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    if (x <= x1) { const [x0, y0] = points[i - 1]; return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0); }
  }
  return points[points.length - 1][1];
}

/** 256 RGBA entries: the tone curve with its notch moved to `pivot` (R=G=gray, B=gray+tint). */
export function curveLut(pivot = NOTCH) {
  const lut = new Uint8Array(1024);
  const p = Math.fround(pivot);
  for (let l = 0; l < 256; l++) {
    const source = l <= p ? (l * NOTCH) / Math.max(p, 1) : NOTCH + ((l - p) * (255 - NOTCH)) / Math.max(255 - p, 1);
    const gray = interp(source, CURVE), blue = gray + interp(source, BLUE_TINT);
    const g = Math.min(255, Math.max(0, roundEven(gray)));
    lut.set([g, g, Math.min(255, Math.max(0, roundEven(blue))), 255], 4 * l);
  }
  return lut;
}

export const defaultSigma = (width, height) => (1.4 * Math.min(width, height)) / 720;

const gray = (r, g, b) => Math.floor(0.299 * r + 0.587 * g + 0.114 * b + 0.5);
/** OpenCV 8-bit HSV (hue 0-180). */
export function hsv(r, g, b) {
  const v = Math.max(r, g, b), m = Math.min(r, g, b), d = v - m;
  const s = v ? Math.round((255 * d) / v) : 0;
  let h = 0;
  if (d) {
    h = v === r ? (60 * (g - b)) / d : v === g ? 120 + (60 * (b - r)) / d : 240 + (60 * (r - g)) / d;
    if (h < 0) h += 360;
  }
  return [Math.round(h / 2), s, v];
}

function median(histogram, total) {
  // numpy.median of integers: the middle value, or the mean of the two middle ones.
  const lo = (total - 1) >> 1, hi = total >> 1;
  let seen = 0, a = null;
  for (let v = 0; v < 256; v++) {
    seen += histogram[v];
    if (a === null && seen > lo) a = v;
    if (seen > hi) return (a + v) / 2;
  }
  return a;
}

/** Brightness to put the notch on, from an RGBA analysis frame, or null (solarize.pitch_luma). */
export function pitchLuma(px, w, h) {
  const grass = new Uint32Array(256);
  let grassCount = 0, satSum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const [hh, s, v] = hsv(px[i], px[i + 1], px[i + 2]);
    satSum += s;
    if (hh >= 32 && hh <= 95 && s >= 40 && v >= 30) { grass[gray(px[i], px[i + 1], px[i + 2])]++; grassCount++; }
  }
  const n = w * h;
  if (grassCount / n >= 0.05) return median(grass, grassCount);
  if (satSum / n > 25) return null;
  const histogram = new Float64Array(256);
  for (let y = Math.floor(h / 3); y < h; y++)
    for (let x = 0; x < w; x++) { const i = 4 * (y * w + x); histogram[gray(px[i], px[i + 1], px[i + 2])]++; }
  let best = 16, bestValue = -1;
  for (let v = 16; v < 240; v++) {
    let s = 0;
    for (let k = -4; k <= 4; k++) if (v + k >= 0 && v + k < 256) s += histogram[v + k];
    if (s > bestValue) { bestValue = s; best = v; }
  }
  return best;
}

/** 64x36 gray thumbnail of a 256x144 RGBA analysis frame. */
export function thumbnail(px) {
  const out = new Float32Array(64 * 36);
  for (let y = 0; y < 36; y++)
    for (let x = 0; x < 64; x++) {
      let s = 0;
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 4; dx++) { const i = 4 * ((4 * y + dy) * ANALYSIS_W + 4 * x + dx); s += gray(px[i], px[i + 1], px[i + 2]); }
      out[y * 64 + x] = s / 16;
    }
  return out;
}

export function isCut(previous, current, threshold = 30) {
  if (!previous) return false;
  let s = 0;
  for (let i = 0; i < current.length; i++) s += Math.abs(current[i] - previous[i]);
  return s / current.length > threshold;
}

/** Per-stream state of the night look; call seek() whenever the stream jumps. */
export class NightPitch {
  constructor() { this.pivot = NOTCH; this.lut = curveLut(); this.previous = null; this.settled = false; }
  seek() { this.previous = null; this.settled = false; }
  /** Updates the notch from an analysis frame of the caption-cleaned picture. */
  observe(px) {
    const current = thumbnail(px);
    if (isCut(this.previous, current)) this.settled = false;
    this.previous = current;
    const measured = pitchLuma(px, ANALYSIS_W, ANALYSIS_H);
    if (measured !== null) {
      this.pivot = this.settled ? 0.9 * this.pivot + 0.1 * measured : measured;
      this.settled = true;
      this.lut = curveLut(this.pivot);
    }
  }
}
