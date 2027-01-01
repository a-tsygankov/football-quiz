// ISO BMFF (MP4, MOV) demuxer for the first video track, progressive or fragmented.
// Reads only box headers, moov and moof from the Blob; sample bytes are read on demand.

const fourcc = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const hex2 = (n) => n.toString(16).padStart(2, '0');

function* boxes(view, start, end) {
  let o = start;
  while (o + 8 <= end) {
    let size = view.getUint32(o), header = 8;
    const type = fourcc(view, o + 4);
    if (size === 1) { size = Number(view.getBigUint64(o + 8)); header = 16; }
    else if (size === 0) size = end - o;
    if (size < header || o + size > end) return;
    yield { type, start: o, body: o + header, end: o + size };
    o += size;
  }
}
const child = (view, box, type) => { for (const b of boxes(view, box.body, box.end)) if (b.type === type) return b; return null; };
const path = (view, box, ...types) => types.reduce((b, t) => b && child(view, b, t), box);

/** Top-level boxes of a Blob, reading 16-byte headers only. */
async function topLevel(blob) {
  const found = [];
  let o = 0;
  while (o + 8 <= blob.size) {
    const v = new DataView(await blob.slice(o, o + 16).arrayBuffer());
    let size = v.getUint32(0), header = 8;
    if (size === 1 && v.byteLength >= 16) { size = Number(v.getBigUint64(8)); header = 16; }
    else if (size === 0) size = blob.size - o;
    if (size < header) break;
    found.push({ type: fourcc(v, 4), start: o, size, header });
    o += size;
  }
  return found;
}

function codecOf(view, entry) {
  const kids = entry.body + 78; // visual sample entry fields
  const box = (t) => { for (const b of boxes(view, kids, entry.end)) if (b.type === t) return b; return null; };
  const bytes = (b) => new Uint8Array(view.buffer.slice(view.byteOffset + b.body, view.byteOffset + b.end));
  if (entry.type === 'avc1' || entry.type === 'avc3') {
    const c = box('avcC');
    if (!c) throw Error('The H.264 track has no decoder configuration');
    const d = bytes(c);
    return { codec: entry.type + '.' + hex2(d[1]) + hex2(d[2]) + hex2(d[3]), description: d };
  }
  if (entry.type === 'hvc1' || entry.type === 'hev1') {
    const c = box('hvcC');
    if (!c) throw Error('The HEVC track has no decoder configuration');
    const d = bytes(c);
    const space = d[1] >> 6, tier = (d[1] >> 5) & 1, profile = d[1] & 31;
    let compat = ((d[2] << 24) | (d[3] << 16) | (d[4] << 8) | d[5]) >>> 0, reversed = 0;
    for (let i = 0; i < 32; i++) { reversed = ((reversed << 1) | (compat & 1)) >>> 0; compat >>>= 1; }
    const constraints = Array.from(d.slice(6, 12));
    while (constraints.length && !constraints[constraints.length - 1]) constraints.pop();
    const parts = [entry.type, ['', 'A', 'B', 'C'][space] + profile, reversed.toString(16), (tier ? 'H' : 'L') + d[12], ...constraints.map((b) => b.toString(16))];
    return { codec: parts.join('.'), description: d };
  }
  if (entry.type === 'vp09') {
    const c = box('vpcC');
    if (!c) return { codec: 'vp09.00.10.08' };
    const d = bytes(c);
    return { codec: `vp09.${String(d[4]).padStart(2, '0')}.${String(d[5]).padStart(2, '0')}.${String(d[6] >> 4).padStart(2, '0')}` };
  }
  if (entry.type === 'av01') {
    const c = box('av1C');
    if (!c) throw Error('The AV1 track has no decoder configuration');
    const d = bytes(c);
    const profile = d[1] >> 5, level = d[1] & 31, tier = d[2] >> 7, high = (d[2] >> 6) & 1, twelve = (d[2] >> 5) & 1;
    const depth = high ? (twelve ? 12 : 10) : 8;
    return { codec: `av01.${profile}.${String(level).padStart(2, '0')}${tier ? 'H' : 'M'}.${String(depth).padStart(2, '0')}`, description: d };
  }
  throw Error('The video uses the codec "' + entry.type + '", which the editor cannot read. Convert it to an MP4 with H.264 video, then open that file.');
}

function sampleTable(view, stbl) {
  const full = (t) => { const b = child(view, stbl, t); return b && { b, v: view.getUint8(b.body), o: b.body + 4 }; };
  const stts = full('stts'), stsz = full('stsz') || full('stz2'), stsc = full('stsc');
  const stco = full('stco'), co64 = full('co64'), ctts = full('ctts'), stss = full('stss');
  if (!stts || !stsz || !stsc || !(stco || co64)) return [];
  const count = view.getUint32(stsz.o + 4), fixed = view.getUint32(stsz.o);
  const samples = new Array(count);
  let n = 0, dts = 0;
  for (let i = 0, e = view.getUint32(stts.o); i < e; i++) {
    const c = view.getUint32(stts.o + 4 + 8 * i), delta = view.getUint32(stts.o + 8 + 8 * i);
    for (let j = 0; j < c && n < count; j++, n++) { samples[n] = { dts, cts: dts, duration: delta, key: !stss, size: fixed || view.getUint32(stsz.o + 8 + 4 * n), offset: 0 }; dts += delta; }
  }
  samples.length = n;
  if (ctts) {
    let k = 0;
    for (let i = 0, e = view.getUint32(ctts.o); i < e; i++) {
      const c = view.getUint32(ctts.o + 4 + 8 * i);
      const off = ctts.v ? view.getInt32(ctts.o + 8 + 8 * i) : view.getUint32(ctts.o + 8 + 8 * i);
      for (let j = 0; j < c && k < n; j++, k++) samples[k].cts = samples[k].dts + off;
    }
  }
  if (stss) for (let i = 0, e = view.getUint32(stss.o); i < e; i++) { const s = samples[view.getUint32(stss.o + 4 + 4 * i) - 1]; if (s) s.key = true; }
  const chunks = stco ? view.getUint32(stco.o) : view.getUint32(co64.o);
  const chunkOffset = (c) => stco ? view.getUint32(stco.o + 4 + 4 * c) : Number(view.getBigUint64(co64.o + 4 + 8 * c));
  const runs = view.getUint32(stsc.o);
  let s = 0;
  for (let r = 0; r < runs; r++) {
    const first = view.getUint32(stsc.o + 4 + 12 * r) - 1, per = view.getUint32(stsc.o + 8 + 12 * r);
    const last = r + 1 < runs ? view.getUint32(stsc.o + 4 + 12 * (r + 1)) - 1 : chunks;
    for (let c = first; c < last && s < n; c++) {
      let o = chunkOffset(c);
      for (let j = 0; j < per && s < n; j++, s++) { samples[s].offset = o; o += samples[s].size; }
    }
  }
  return samples;
}

function fragmentSamples(view, moofStart, trackId, trex, startDts) {
  const moof = { body: 8 + 0, end: view.byteLength };
  const found = [];
  let dts = startDts;
  for (const traf of boxes(view, moof.body, moof.end)) {
    if (traf.type !== 'traf') continue;
    const tfhd = child(view, traf, 'tfhd');
    if (!tfhd || view.getUint32(tfhd.body + 4) !== trackId) continue;
    const flags = view.getUint32(tfhd.body) & 0xffffff;
    let o = tfhd.body + 8, base = moofStart;
    if (flags & 1) { base = Number(view.getBigUint64(o)); o += 8; }
    if (flags & 2) o += 4;
    const defDuration = flags & 8 ? view.getUint32((o += 4) - 4) : trex.duration;
    const defSize = flags & 16 ? view.getUint32((o += 4) - 4) : trex.size;
    const defFlags = flags & 32 ? view.getUint32((o += 4) - 4) : trex.flags;
    const tfdt = child(view, traf, 'tfdt');
    if (tfdt) dts = view.getUint8(tfdt.body) ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4);
    for (const trun of boxes(view, traf.body, traf.end)) {
      if (trun.type !== 'trun') continue;
      const version = view.getUint8(trun.body), tf = view.getUint32(trun.body) & 0xffffff;
      const count = view.getUint32(trun.body + 4);
      let p = trun.body + 8, data = base;
      if (tf & 1) { data = base + view.getInt32(p); p += 4; }
      let firstFlags = null;
      if (tf & 4) { firstFlags = view.getUint32(p); p += 4; }
      for (let i = 0; i < count; i++) {
        const duration = tf & 0x100 ? view.getUint32((p += 4) - 4) : defDuration;
        const size = tf & 0x200 ? view.getUint32((p += 4) - 4) : defSize;
        let sf = tf & 0x400 ? view.getUint32((p += 4) - 4) : defFlags;
        if (i === 0 && firstFlags !== null) sf = firstFlags;
        let cto = 0;
        if (tf & 0x800) { cto = version ? view.getInt32(p) : view.getUint32(p); p += 4; }
        found.push({ dts, cts: dts + cto, duration, size, offset: data, key: !((sf >> 16) & 1) });
        data += size; dts += duration;
      }
    }
  }
  return { samples: found, dts };
}

/** Parses the first video track of an MP4/MOV Blob. */
export async function demux(blob) {
  const top = await topLevel(blob);
  const moovBox = top.find((b) => b.type === 'moov');
  if (!moovBox) throw Error('Not an MP4 or MOV file');
  const view = new DataView(await blob.slice(moovBox.start, moovBox.start + moovBox.size).arrayBuffer());
  const moov = { body: moovBox.header, end: view.byteLength };
  let track = null;
  for (const trak of boxes(view, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const hdlr = path(view, trak, 'mdia', 'hdlr');
    if (!hdlr || fourcc(view, hdlr.body + 8) !== 'vide') continue;
    track = trak; break;
  }
  if (!track) throw Error('The file has no video in it. Choose another file.');
  const tkhd = child(view, track, 'tkhd');
  const trackId = view.getUint32(tkhd.body + (view.getUint8(tkhd.body) ? 20 : 12));
  const mdhd = path(view, track, 'mdia', 'mdhd');
  const timescale = view.getUint32(mdhd.body + (view.getUint8(mdhd.body) ? 20 : 12));
  const stbl = path(view, track, 'mdia', 'minf', 'stbl');
  const stsd = child(view, stbl, 'stsd');
  const entry = boxes(view, stsd.body + 8, stsd.end).next().value;
  if (!entry) throw Error('The video track has no sample description');
  const { codec, description } = codecOf(view, entry);
  const width = view.getUint16(entry.body + 24), height = view.getUint16(entry.body + 26);
  let samples = sampleTable(view, stbl);
  const mvex = child(view, moov, 'mvex');
  if (mvex) {
    let trex = { duration: 0, size: 0, flags: 0 };
    for (const t of boxes(view, mvex.body, mvex.end))
      if (t.type === 'trex' && view.getUint32(t.body + 4) === trackId)
        trex = { duration: view.getUint32(t.body + 12), size: view.getUint32(t.body + 16), flags: view.getUint32(t.body + 20) };
    let dts = samples.length ? samples[samples.length - 1].dts + samples[samples.length - 1].duration : 0;
    for (const b of top) {
      if (b.type !== 'moof') continue;
      const v = new DataView(await blob.slice(b.start, b.start + b.size).arrayBuffer());
      const r = fragmentSamples(v, b.start, trackId, trex, dts);
      samples = samples.concat(r.samples); dts = r.dts;
    }
  }
  samples = samples.filter((s) => s.size > 0 && s.offset + s.size <= blob.size);
  if (!samples.length) throw Error('The file has no pictures that can be read; it may be incomplete. Download or copy it again, then open it.');
  if (!samples[0].key) samples[0].key = true;
  const first = Math.min(...samples.map((s) => s.cts));
  const deltas = samples.map((s) => s.duration).filter((d) => d > 0).sort((a, b) => a - b);
  const median = deltas.length ? deltas[deltas.length >> 1] : timescale / 25;
  let fps = timescale / median;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) fps = 25;
  return { codec, description, width, height, timescale, samples, start: first, fps };
}
