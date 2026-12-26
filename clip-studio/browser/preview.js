// Live filter preview: draws each frame of the source <video> through the export's WebGL filters
// into a canvas laid over the player, so the chosen look shows while scrubbing and playing.
// Episode masks are filled like the export fills them. Captions are not hidden here: that needs a
// scan of the whole source and happens at export.
import { Renderer, maskBoxes } from './gl.js';
import { NightPitch, defaultSigma, ANALYSIS_W, ANALYSIS_H } from './night.js';

const MAX_WIDTH = 1280;

export class FilterPreview {
  /** video: the source player; canvas: an absolutely positioned canvas in the same parent. */
  constructor(video, canvas) {
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('bitmaprenderer');
    this.filter = 'none';
    this.masks = [];
    this.maskKey = '[]';
    this.fps = 0;
    this.time = 0;
    this.look = new NightPitch();
    this.gl = null;
    this.size = '';
    this.drawing = false;
    this.again = false;
    this.failed = false;
    this.callback = 0;
    /** False until a frame of the current source is on the canvas; the last source's picture never shows. */
    this.drawn = false;
    this.source = 0;
    video.addEventListener('seeked', () => { this.look.seek(); this.draw(); });
    video.addEventListener('loadeddata', () => { this.look.seek(); this.draw(); });
    video.addEventListener('emptied', () => {
      this.drawn = false;
      this.source++;
      if (this.callback) video.cancelVideoFrameCallback(this.callback);
      this.callback = 0;
      this.sync();
    });
    video.addEventListener('play', () => this.watch());
    new ResizeObserver(() => this.layout()).observe(video);
  }

  get active() {
    return (this.filter !== 'none' || this.masks.length > 0) && !this.failed && this.video.videoWidth > 0;
  }

  /** Chooses the filter to show: night, gray, neutral or none (none hides the preview). */
  set(filter) {
    this.filter = filter;
    this.look.seek();
    this.sync();
    this.draw();
  }

  /** Masks in percent of the source frame and source seconds, as the export takes them. */
  setMasks(masks, fps) {
    const key = JSON.stringify([masks, fps]);
    if (key === this.maskKey) return;
    this.maskKey = key;
    this.masks = masks.slice(0, 200);
    this.fps = fps;
    this.sync();
    this.draw();
  }

  sync() {
    const on = this.active;
    this.canvas.hidden = !on || !this.drawn;
    // The canvas would cover the native controls; the editor has its own play and scrub controls.
    this.video.controls = !on;
    if (on) { this.layout(); this.watch(); }
  }

  /** Places the canvas over the video's picture box (object-fit: contain). */
  layout() {
    const v = this.video;
    if (!v.videoWidth || !v.clientWidth) return;
    const scale = Math.min(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight);
    const w = v.videoWidth * scale, h = v.videoHeight * scale;
    Object.assign(this.canvas.style, {
      left: v.offsetLeft + (v.clientWidth - w) / 2 + 'px',
      top: v.offsetTop + (v.clientHeight - h) / 2 + 'px',
      width: w + 'px',
      height: h + 'px',
    });
  }

  watch() {
    const v = this.video;
    if (this.callback || !this.active || !v.requestVideoFrameCallback) return;
    this.callback = v.requestVideoFrameCallback((_, meta) => {
      this.callback = 0;
      this.time = meta.mediaTime;
      this.draw();
      if (!v.paused) this.watch();
    });
  }

  /** Renders the current frame; frames that arrive mid-draw collapse into one more draw. */
  async draw() {
    if (!this.active || this.video.readyState < 2) return;
    if (this.drawing) { this.again = true; return; }
    this.drawing = true;
    try {
      do {
        this.again = false;
        await this.frame();
      } while (this.again && this.active);
    } catch (e) {
      console.warn('Filter preview is off:', e);
      this.failed = true;
      this.sync();
    } finally {
      this.drawing = false;
    }
  }

  setup(w, h) {
    const key = w + 'x' + h;
    if (this.size === key) return;
    this.gl?.destroy();
    const pw = Math.min(w, MAX_WIDTH), ph = Math.max(2, Math.round((h * pw) / w));
    const gl = new Renderer(pw, ph);
    this.gl = gl;
    this.size = key;
    this.input = gl.input();
    this.out = gl.target(w, h);
    this.analysis = gl.target(ANALYSIS_W, ANALYSIS_H);
    this.sigma = defaultSigma(w, h);
    this.canvas.width = pw;
    this.canvas.height = ph;
  }

  async frame() {
    const v = this.video, w = v.videoWidth, h = v.videoHeight, source = this.source;
    this.setup(w, h);
    const gl = this.gl;
    let frame;
    try {
      frame = new VideoFrame(v, { timestamp: Math.round(v.currentTime * 1e6) });
    } catch {
      return; // No decoded frame yet (a new source is loading); loadeddata or seeked draws again.
    }
    try { await gl.upload(this.input, frame); } finally { frame.close(); }
    if (source !== this.source) return; // another video was opened meanwhile
    if (this.filter === 'night') {
      gl.resample(this.input, w, h, [0, 0, w, h], this.analysis);
      this.look.observe(gl.read(this.analysis));
    }
    gl.filter(this.input, this.out, { x: 0, y: 0, w, h }, this.filter, this.look.lut, this.sigma);
    if (this.masks.length && this.fps) {
      const count = Math.round(v.duration * this.fps) || 1;
      const time = v.paused ? v.currentTime : this.time || v.currentTime;
      gl.masks(this.out, maskBoxes(this.masks, this.fps, count, [0, 0, w, h], w, h), Math.floor(time * this.fps + 1e-3));
    }
    gl.resample(this.out, w, h, [0, 0, w, h], null);
    this.ctx.transferFromImageBitmap(gl.canvas.transferToImageBitmap());
    if (!this.drawn) {
      this.drawn = true;
      this.canvas.hidden = !this.active;
    }
  }
}
