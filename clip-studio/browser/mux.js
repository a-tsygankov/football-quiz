// Minimal MP4 writer for one H.264 track, moov before mdat (fast start).

const enc = new TextEncoder();
function u32(n) { return new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]); }
function u16(n) { return new Uint8Array([(n >>> 8) & 255, n & 255]); }
function cat(parts) {
  const size = parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function box(type, ...parts) { const body = cat(parts); return cat([u32(body.length + 8), enc.encode(type), body]); }
function full(type, version, flags, ...parts) { return box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts); }
const zeros = (n) => new Uint8Array(n);
const MATRIX = cat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);

/**
 * samples: [{data: Uint8Array, pts, key}] in decode order, pts in microseconds.
 * Returns a Blob holding a playable MP4.
 */
export function muxMp4({ width, height, fps, avcC, samples }) {
  const timescale = 90000;
  const n = samples.length;
  const dts = samples.map((_, i) => Math.round((i * timescale) / fps));
  const end = Math.round((n * timescale) / fps);
  const pts = samples.map((s) => Math.round((s.pts * timescale) / 1e6));
  const durations = dts.map((d, i) => (i + 1 < n ? dts[i + 1] : end) - d);
  const offsets = pts.map((p, i) => p - dts[i]);
  const reordered = offsets.some((o) => o !== 0);

  const runs = [];
  for (const d of durations) { const last = runs[runs.length - 1]; if (last && last[1] === d) last[0]++; else runs.push([1, d]); }
  const stts = full('stts', 0, 0, u32(runs.length), ...runs.flatMap(([c, d]) => [u32(c), u32(d)]));
  const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const stss = keys.length === n ? null : full('stss', 0, 0, u32(keys.length), ...keys.map(u32));
  let ctts = null;
  if (reordered) {
    const cr = [];
    for (const o of offsets) { const last = cr[cr.length - 1]; if (last && last[1] === o) last[0]++; else cr.push([1, o]); }
    ctts = full('ctts', 1, 0, u32(cr.length), ...cr.flatMap(([c, o]) => [u32(c), u32(o >>> 0)]));
  }
  const stsz = full('stsz', 0, 0, u32(0), u32(n), ...samples.map((s) => u32(s.data.length)));
  const stsc = full('stsc', 0, 0, u32(1), u32(1), u32(n), u32(1));
  const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0),
    u16(1), zeros(32), u16(0x18), u16(0xffff), box('avcC', avcC));
  const stsd = full('stsd', 0, 0, u32(1), avc1);
  const movieDuration = Math.round((end * 1000) / timescale);

  const moov = (chunkOffset) => box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(movieDuration), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2)),
    box('trak',
      full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(movieDuration), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16)),
      box('mdia',
        full('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(end), u16(0x55c4), u16(0)),
        full('hdlr', 0, 0, u32(0), enc.encode('vide'), zeros(12), enc.encode('VideoHandler\0')),
        box('minf',
          full('vmhd', 0, 1, zeros(8)),
          box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
          box('stbl', stsd, stts, ...(stss ? [stss] : []), ...(ctts ? [ctts] : []), stsc, stsz, full('stco', 0, 0, u32(1), u32(chunkOffset)))))));

  const ftyp = box('ftyp', enc.encode('isom'), u32(0x200), enc.encode('isomiso2avc1mp41'));
  const size = moov(0).length;
  const dataSize = samples.reduce((s, x) => s + x.data.length, 0);
  if (ftyp.length + size + 8 + dataSize > 0xffffffff) throw Error('The export is too large for one MP4. Choose a lower export resolution, or export the clips as separate files.');
  const header = cat([u32(dataSize + 8), enc.encode('mdat')]);
  return new Blob([ftyp, moov(ftyp.length + size + 8), header, ...samples.map((s) => s.data)], { type: 'video/mp4' });
}
