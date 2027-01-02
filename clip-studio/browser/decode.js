// Frame-accurate reading of a demuxed track with WebCodecs.
// Timeline frame n is the last presented frame at or before n / fps (half a frame of tolerance),
// so a constant-rate source maps frame for frame and a variable-rate one is resampled.

const WINDOW = 4 * 1024 * 1024;

export class FrameReader {
  constructor(blob, track, frames) {
    this.blob = blob;
    this.track = track;
    this.fps = track.fps;
    const samples = track.samples;
    const order = samples.map((_, i) => i).sort((a, b) => samples[a].cts - samples[b].cts);
    this.decodeOfPres = Int32Array.from(order);
    this.presOfTimestamp = new Map();
    this.timestamps = order.map((d, p) => {
      const us = Math.round(((samples[d].cts - track.start) * 1e6) / track.timescale);
      this.presOfTimestamp.set(us, p);
      return us;
    });
    this.frames = frames;
    this.map = new Int32Array(frames);
    for (let n = 0, p = 0; n < frames; n++) {
      const limit = ((n + 0.5) * 1e6) / this.fps;
      while (p + 1 < order.length && this.timestamps[p + 1] <= limit) p++;
      this.map[n] = p;
    }
    this.config = { codec: track.codec, codedWidth: track.width, codedHeight: track.height, hardwareAcceleration: 'no-preference' };
    if (track.description) this.config.description = track.description;
    this.cache = null;
  }

  async bytes(s) {
    const c = this.cache;
    if (c && s.offset >= c.start && s.offset + s.size <= c.start + c.data.byteLength)
      return c.data.subarray(s.offset - c.start, s.offset - c.start + s.size);
    const end = Math.min(this.blob.size, s.offset + Math.max(s.size, WINDOW));
    this.cache = { start: s.offset, data: new Uint8Array(await this.blob.slice(s.offset, end).arrayBuffer()) };
    return this.cache.data.subarray(0, s.size);
  }

  /** Yields {index, frame} for timeline frames lo..hi-1. The caller closes every frame. */
  async *read(lo, hi) {
    if (!(lo >= 0 && hi <= this.frames && lo < hi)) throw Error('The clip starts or ends outside the video. Set its start and end again in Cut clips.');
    const samples = this.track.samples;
    const firstPres = this.map[lo], lastPres = this.map[hi - 1];
    let dStart = Infinity, dEnd = -1;
    for (let p = firstPres; p <= lastPres; p++) {
      const d = this.decodeOfPres[p];
      if (d < dStart) dStart = d;
      if (d > dEnd) dEnd = d;
    }
    while (dStart > 0 && !samples[dStart].key) dStart--;
    // Frames that decode after dEnd can still be presented before lastPres; read to the next keyframe.
    let feedEnd = dEnd;
    while (feedEnd + 1 < samples.length && !samples[feedEnd + 1].key) feedEnd++;

    const queue = [];
    let error = null, dirty = false, resolve = null, flushed = false, flushing = false;
    const notify = () => { dirty = true; if (resolve) { const r = resolve; resolve = null; r(); } };
    const wait = () => (dirty ? Promise.resolve() : new Promise((r) => (resolve = r)));
    const decoder = new VideoDecoder({ output: (f) => { queue.push(f); notify(); }, error: (e) => { error = e; notify(); } });
    decoder.addEventListener('dequeue', notify);
    decoder.configure(this.config);
    let d = dStart, n = lo;
    try {
      while (n < hi) {
        dirty = false;
        if (error) throw Error('The browser could not decode this video (' + (error.message || error) + '). Try again; if it keeps failing, convert the video to an MP4 with H.264 video and open that.');
        if (queue.length) {
          const frame = queue.shift();
          const p = this.presOfTimestamp.get(frame.timestamp) ?? -1;
          if (p < this.map[n]) { frame.close(); continue; }
          // Every timeline frame up to this one; repeats share a decoded frame.
          let last = n;
          while (last + 1 < hi && this.map[last + 1] <= p) last++;
          for (; n < last; n++) yield { index: n, frame: frame.clone() };
          n++;
          yield { index: last, frame };
          continue;
        }
        if (d <= feedEnd) {
          while (d <= feedEnd && decoder.decodeQueueSize < 6 && queue.length < 3) {
            const s = samples[d];
            const data = await this.bytes(s);
            decoder.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: this.timestamps[this.presIndex(d)], duration: Math.round((s.duration * 1e6) / this.track.timescale), data }));
            d++;
          }
          if (!queue.length && decoder.decodeQueueSize) await wait();
        } else if (!flushing) {
          flushing = true;
          decoder.flush().then(() => { flushed = true; notify(); }, (e) => { error = error || e; notify(); });
        } else if (flushed) {
          throw Error('The video ends earlier than it says. Move the end of the clip a little earlier in Cut clips, or import the video again.');
        } else await wait();
      }
    } finally {
      for (const f of queue) f.close();
      if (decoder.state !== 'closed') decoder.close();
    }
  }

  presIndex(d) {
    if (!this.presOfDecode) {
      this.presOfDecode = new Int32Array(this.decodeOfPres.length);
      this.decodeOfPres.forEach((dd, p) => (this.presOfDecode[dd] = p));
    }
    return this.presOfDecode[d];
  }

  /** One timeline frame. */
  async frame(n) {
    for await (const { frame } of this.read(n, n + 1)) return frame;
    throw Error('A picture of this video could not be read. Import the video again.');
  }
}

export async function decoderSupported(config) {
  try { return (await VideoDecoder.isConfigSupported(config)).supported; } catch { return false; }
}
