// Clip Studio's in-browser media engine: import, thumbnails, rendering and ZIP, with no
// FFmpeg or local service. WebCodecs decodes and encodes, WebGL2 filters, and the
// container work (MP4 demux/mux, ZIP) is plain JavaScript in this folder.

import { demux } from './mp4.js';
import { FrameReader, decoderSupported } from './decode.js';
import { Renderer, maskBoxes } from './gl.js';
import { NightPitch, defaultSigma, ANALYSIS_W, ANALYSIS_H } from './night.js';
import { CaptionFinder, CaptionHider, TITLE_ZONE, TitleFinder, analysisScale, strokes, zoneBox } from './captions.js';
import { muxMp4 } from './mux.js';
import { zipStored } from './zip.js';

export const RESOLUTIONS = [2160, 1440, 1080, 720, 480, 360, 240, 144];
const MAX_SECONDS = 900; // like MAX_SOURCE_SECONDS in app.py
const sources = new Map();
const renders = new Map();

/** Why the engine cannot run here, or null when it can. */
export function unsupportedReason() {
  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined')
    return 'This browser has no WebCodecs video support.';
  if (typeof OffscreenCanvas === 'undefined') return 'This browser has no OffscreenCanvas.';
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    if (!gl) return 'This browser has no WebGL2.';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { return 'This browser has no WebGL2.'; }
  return null;
}

function slug(value) {
  return Array.from(String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, ''))
    .slice(0, 64).join('').replace(/-+$/, '') || 'clip';
}

/** Opens an MP4/MOV Blob as an editing source. Returns the same shape as the service's /import. */
export async function openSource(blob, title = 'clip') {
  const track = await demux(blob);
  const config = { codec: track.codec, codedWidth: track.width, codedHeight: track.height, ...(track.description ? { description: track.description } : {}) };
  if (!(await decoderSupported(config))) throw Error(`This browser cannot decode ${track.codec} video. Convert it to an MP4 with H.264 video, then open that file.`);
  const fps = track.fps;
  // Not Math.max(...): a long video has more samples than a call can take arguments.
  const lastPts = track.samples.reduce((last, s) => Math.max(last, s.cts), 0) - track.start;
  const natural = Math.max(1, Math.round(((lastPts / track.timescale) * fps) + 1));
  const frames = Math.min(natural, Math.floor(MAX_SECONDS * fps));
  const reader = new FrameReader(blob, track, frames);
  const first = await reader.frame(0);
  const width = first.displayWidth, height = first.displayHeight;
  first.close();
  const id = 'local-' + crypto.randomUUID();
  const url = URL.createObjectURL(blob);
  sources.set(id, { blob, track, reader, fps, frames, width, height, url, captions: null });
  return { id, url, duration: frames / fps, fps, frames, width, height, title, prefix: slug(title), engine: 'browser' };
}

export function source(id) {
  const s = sources.get(id);
  if (!s) throw Error('This video is no longer open. Import it again, then retry.');
  return s;
}

/**
 * Forgets an opened video. What was rendered from it stays, because downloads and saves use it,
 * and a filmstrip still being made finishes from the file it already has.
 */
export function closeSource(id) {
  const s = sources.get(id);
  if (!s) return;
  sources.delete(id);
  URL.revokeObjectURL(s.url);
  if (s.filmstrip) URL.revokeObjectURL(s.filmstrip);
}

/** A 16-tile JPEG filmstrip (data URL), like the service's /filmstrip. */
export async function filmstrip(id) {
  const s = source(id);
  if (s.filmstrip) return s.filmstrip;
  const tiles = 16, tw = 128, th = 72, canvas = new OffscreenCanvas(tiles * tw, th), ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < tiles; i++) {
    const frame = await s.reader.frame(Math.floor(((2 * i + 1) * s.frames) / (2 * tiles)));
    const scale = Math.min(tw / s.width, th / s.height), w = Math.max(1, Math.round(s.width * scale)), h = Math.max(1, Math.round(s.height * scale));
    ctx.drawImage(frame, i * tw + Math.floor((tw - w) / 2), Math.floor((th - h) / 2), w, h);
    frame.close();
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  s.filmstrip = URL.createObjectURL(blob);
  return s.filmstrip;
}

/** JPEG frames spread over an episode for the AI helper: [{t, data (base64)}]. */
export async function episodeFrames(id, start, end, count = 4, maxWidth = 768) {
  const s = source(id), out = [];
  for (let i = 0; i < count; i++) {
    const t = start + ((end - start) * (i + 0.5)) / count;
    const n = Math.max(0, Math.min(s.frames - 1, Math.floor(t * s.fps)));
    const frame = await s.reader.frame(n);
    const w = Math.min(maxWidth, s.width), h = Math.round((s.height * w) / s.width);
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(frame, 0, 0, w, h);
    frame.close();
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
    let binary = '';
    for (let k = 0; k < bytes.length; k += 0x8000) binary += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
    out.push({ t: Math.round(t * 100) / 100, data: btoa(binary) });
  }
  return out;
}

// ---------- Edit plan: the same checks as the service's edit_plan, output_dimensions and mask_plan ----------

export function editPlan(d, fps, count) {
  let segments = d.segments ?? [{ start: d.start, end: d.end }];
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > 20) throw Error('One file can hold 1 to 20 clips. Select fewer clips in Export, or export them as separate files.');
  const ranges = [], joins = [];
  segments.forEach((seg, i) => {
    const start = Number(seg.start), end = Number(seg.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(start >= 0 && start < end && end <= count / fps + 0.001)) throw Error('The clip starts or ends outside the video. Set its start and end again in Cut clips.');
    const lo = Math.round(start * fps), hi = Math.min(count, Math.round(end * fps));
    if (hi <= lo) throw Error('The clip is shorter than one frame. Move its start and end further apart in Cut clips.');
    if (ranges.length && lo < ranges[ranges.length - 1][1]) throw Error('Two clips overlap. Trim one of them in Cut clips so that it ends before the next one starts.');
    ranges.push([lo, hi]);
    if (i) {
      const t = seg.transition || {}, kind = t.kind || 'cut', sec = Number(t.duration || 0);
      if (!['cut', 'dissolve', 'dip-black', 'wipe-left'].includes(kind) || !Number.isFinite(sec) || sec < 0 || sec > 2) throw Error('A transition must be between 0 and 2 seconds. Change its length in Export.');
      const n = kind === 'cut' ? 0 : Math.round(sec * fps);
      if (kind !== 'cut' && n < 2) throw Error('A transition is too short. Make it longer in Export, or choose a plain cut.');
      joins.push([kind, n]);
    }
  });
  ranges.forEach(([lo, hi], i) => {
    if ((i ? joins[i - 1][1] : 0) + (i < joins.length ? joins[i][1] : 0) >= hi - lo) throw Error('The transitions are longer than the clip between them. Shorten them in Export, or make the clip longer in Cut clips.');
  });
  if (ranges.reduce((s, [lo, hi]) => s + hi - lo, 0) > 60 * fps) throw Error('One file can be up to 60 seconds long. Trim the clip in Cut clips, or export the clips as separate files.');
  return { ranges, joins };
}

export function outputDimensions(width, height, resolution) {
  if (resolution === 'original') return [width, height];
  if (!Number.isInteger(resolution) || !RESOLUTIONS.includes(resolution)) throw Error('Invalid export resolution');
  const short = Math.min(width, height);
  if (resolution > short) throw Error('The export resolution is larger than the cropped picture. Choose a lower export resolution, or crop less.');
  return [width, height].map((size) => 2 * Math.floor((size * resolution + short) / (2 * short)));
}

// ---------- Encoder ----------

const LEVELS = [[0x1f, 3600, 108000], [0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920], [0x3d, 139264, 8355840], [0x3e, 139264, 16711680]];

async function encoderConfig(width, height, fps) {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const level = (LEVELS.find(([, frame, rate]) => mbs <= frame && mbs * fps <= rate) || LEVELS[LEVELS.length - 1])[0];
  const bitrate = Math.round(Math.min(50e6, Math.max(1e6, width * height * fps * 0.1)));
  for (const accel of ['no-preference', 'prefer-software'])
    for (const profile of ['640000', '4d0000', '42e000']) {
      const codec = 'avc1.' + profile.slice(0, 4) + level.toString(16).padStart(2, '0');
      const config = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality', hardwareAcceleration: accel };
      try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* try the next */ }
    }
  throw Error('This browser cannot encode H.264 video at ' + width + ' × ' + height + '. Choose a lower export resolution, or use a current Chrome, Edge or Safari.');
}

class Mp4Writer {
  constructor(config, fps) {
    this.fps = fps; this.config = config; this.samples = []; this.avcC = null; this.error = null; this.count = 0;
    this.waiters = [];
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description && !this.avcC) this.avcC = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer ? meta.decoderConfig.description : meta.decoderConfig.description.buffer.slice(meta.decoderConfig.description.byteOffset, meta.decoderConfig.description.byteOffset + meta.decoderConfig.description.byteLength));
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.samples.push({ data, pts: chunk.timestamp, key: chunk.type === 'key' });
      },
      error: (e) => { this.error = e; this.wake(); },
    });
    this.encoder.addEventListener('dequeue', () => this.wake());
    this.encoder.configure(config);
    this.gop = Math.max(1, Math.round(fps * 2));
  }
  wake() { const w = this.waiters; this.waiters = []; w.forEach((r) => r()); }
  async add(canvas) {
    if (this.error) throw this.error;
    while (this.encoder.encodeQueueSize > 4 && !this.error) await new Promise((r) => this.waiters.push(r));
    const n = this.count++;
    const frame = new VideoFrame(canvas, { timestamp: Math.round((n * 1e6) / this.fps), duration: Math.round(1e6 / this.fps) });
    try { this.encoder.encode(frame, { keyFrame: n % this.gop === 0 }); } finally { frame.close(); }
  }
  async finish() {
    await this.encoder.flush();
    if (this.error) throw this.error;
    this.encoder.close();
    if (!this.avcC) throw Error('The browser could not encode this clip. Reload the page and try again, or choose a lower export resolution.');
    return muxMp4({ width: this.config.width, height: this.config.height, fps: this.fps, avcC: this.avcC, samples: this.samples });
  }
  abort() { try { if (this.encoder.state !== 'closed') this.encoder.close(); } catch { /* closed */ } }
}

// ---------- Captions ----------

async function captionHider(s, progress) {
  if (s.captions) return s.captions;
  const scale = analysisScale(s.height);
  const aw = Math.max(2, Math.round(s.width * scale)), ah = Math.max(2, Math.round(s.height * scale));
  const [x0, y0, x1, y1] = zoneBox(aw, ah), [t0, u0, t1, u1] = zoneBox(aw, ah, TITLE_ZONE);
  const gl = new Renderer(1, 1);
  try {
    const input = gl.input(), small = gl.target(aw, ah);
    const finder = new CaptionFinder(aw, ah), titles = new TitleFinder(aw, ah);
    let done = 0;
    for await (const { frame } of s.reader.read(0, s.frames)) {
      try { await gl.upload(input, frame); } finally { frame.close(); }
      gl.resample(input, input.w, input.h, [0, 0, input.w, input.h], small, 1);
      finder.push(strokes(gl.read(small, x0, y0, x1 - x0, y1 - y0), x1 - x0, y1 - y0, ah));
      titles.push(strokes(gl.read(small, t0, u0, t1 - t0, u1 - u0), t1 - t0, u1 - u0, ah, true));
      if (++done % 10 === 0) progress('Scanning source for captions and title cards', (100 * done) / s.frames);
    }
    const events = [...finder.events(), ...titles.events()].sort((a, b) => a.start - b.start);
    s.captions = { hider: new CaptionHider(events, aw, ah, s.fps), scale: [s.width / aw, s.height / ah] };
    return s.captions;
  } finally { gl.destroy(); }
}

// ---------- Rendering ----------

/**
 * Renders an edit like the service's /export: settings {id, segments | start+end, crop, resolution,
 * filter, hideCaptions}, optional masks. Returns {id, blob, url, width, height, cached}.
 */
export async function render(d, progress = () => {}, masks = null) {
  const s = source(d.id);
  const crop = (d.crop || [0, 0, 0, 0]).map(Number);
  if (crop.length !== 4 || !crop.every((v) => Number.isFinite(v) && v >= 0 && v <= 45)) throw Error('Invalid crop');
  const filt = d.filter || 'night';
  if (!['night', 'neutral', 'gray', 'none'].includes(filt)) throw Error('Unknown filter');
  const hide = filt === 'night' && d.hideCaptions !== false;
  const { fps, frames: count, width: w, height: h } = s;
  const { ranges, joins } = editPlan(d, fps, count);
  const [left, top, right, bottom] = crop;
  const x = Math.floor((w * left) / 100), y = Math.floor((h * top) / 100);
  const cw = Math.floor(Math.floor((w * (100 - left - right)) / 100) / 2) * 2, ch = Math.floor(Math.floor((h * (100 - top - bottom)) / 100) / 2) * 2;
  if (cw < 16 || ch < 16) throw Error('The crop leaves almost no picture. Lower the crop percentages in the filter settings.');
  const geometry = [x, y, cw, ch];
  const [ow, oh] = outputDimensions(cw, ch, d.resolution ?? 'original');
  const boxes = maskBoxes(masks, fps, count, geometry, w, h);
  const key = JSON.stringify([d.id, ranges, joins, geometry, ow, oh, filt, hide, boxes]);
  const cached = renders.get(key);
  if (cached) { progress('Reused completed render', 100); return { ...cached, cached: true }; }

  const captions = hide ? await captionHider(s, progress) : null;
  const gl = new Renderer(ow, oh);
  const writer = new Mp4Writer(await encoderConfig(ow, oh, fps), fps);
  try {
    const sigma = defaultSigma(w, h);
    const cropRect = { x, y, w: cw, h: ch };
    const stream = (name) => ({ input: gl.input(), clean: gl.target(w, h), out: gl.target(cw, ch), look: new NightPitch(), name });
    const a = stream('a'), b = joins.some(([, n]) => n) ? stream('b') : null;
    const analysis = gl.target(ANALYSIS_W, ANALYSIS_H);
    const mixed = b ? gl.target(cw, ch) : null;

    async function process(st, frame, index) {
      try { await gl.upload(st.input, frame); } finally { frame.close(); }
      let src = st.input;
      if (captions) {
        const plan = captions.hider.plan(index);
        if (plan) src = gl.fillCaptions(st.input, st.clean, { ...plan, scale: captions.scale });
      }
      if (filt === 'night') {
        gl.resample(src, w, h, [0, 0, w, h], analysis);
        st.look.observe(gl.read(analysis));
      }
      gl.filter(src, st.out, cropRect, filt, st.look.lut, sigma);
      if (boxes.length) gl.masks(st.out, boxes, index);
      return st.out;
    }

    const total = ranges.reduce((t, [lo, hi]) => t + hi - lo, 0) - joins.reduce((t, [, n]) => t + n, 0);
    let written = 0;
    progress('Rendering frames', 0);
    async function emit(tex) {
      gl.resample(tex, cw, ch, [0, 0, cw, ch], null);
      await writer.add(gl.canvas);
      written++;
      if (written % 5 === 0 || written === total) progress('Rendering frames', (100 * written) / total);
    }
    for (let i = 0; i < ranges.length; i++) {
      const [lo, hi] = ranges[i];
      const incoming = i ? joins[i - 1][1] : 0;
      const [kind, n] = i < joins.length ? joins[i] : ['cut', 0];
      a.look.seek();
      const main = s.reader.read(lo + incoming, hi);
      let plain = hi - lo - incoming - n;
      let other = null;
      try {
        for await (const { frame, index } of main) {
          const tex = await process(a, frame, index);
          if (plain > 0) { plain--; await emit(tex); continue; }
          if (!other) { b.look.seek(); other = s.reader.read(ranges[i + 1][0], ranges[i + 1][0] + n)[Symbol.asyncIterator](); }
          const next = await other.next();
          if (next.done) throw Error('The video ends earlier than it says. Move the end of the clip a little earlier in Cut clips, or import the video again.');
          const j = next.value.index - ranges[i + 1][0];
          const otherTex = await process(b, next.value.frame, next.value.index);
          await emit(gl.blend(tex, otherTex, mixed, kind, j / (n - 1)));
        }
      } finally { if (other) await other.return?.(); }
    }
    progress('Finalizing MP4');
    const blob = await writer.finish();
    if (!blob.size) throw Error('The rendered clip came out empty. Try again; if it stays empty, import the video again.');
    const result = { id: 'render-' + crypto.randomUUID(), blob, url: URL.createObjectURL(blob), width: ow, height: oh, encoder: writer.config.codec };
    renders.set(key, result);
    progress('Export ready', 100);
    return { ...result, cached: false };
  } catch (e) {
    writer.abort();
    throw e;
  } finally {
    gl.destroy();
  }
}

export const zip = zipStored;
