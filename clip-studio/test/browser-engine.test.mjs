// Pure parts of the in-browser engine: run with `node --test clip-studio/test`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { curveLut, hsv, pitchLuma, roundEven, NOTCH } from '../browser/night.js';
import { demux } from '../browser/mp4.js';
import { muxMp4 } from '../browser/mux.js';
import { zipStored, crc32 } from '../browser/zip.js';
import { editPlan, outputDimensions } from '../browser/media.js';
import { CaptionFinder, CaptionHider, TITLE_ZONE, TitleFinder, dilateEllipse, textLike, zoneBox } from '../browser/captions.js';
import { gaussianWeights } from '../browser/gl.js';

test('the tone curve matches solarize.curve_lut', () => {
  // Reference rows from video-filters/solarize.py: curve_lut(p)[::37], as BGR.
  const reference = {
    92: [[160, 152, 152], [137, 129, 129], [54, 47, 47], [68, 61, 61], [154, 147, 147], [182, 176, 176], [201, 199, 199]],
    60.5: [[160, 152, 152], [100, 92, 92], [45, 38, 38], [135, 127, 127], [170, 163, 163], [188, 183, 183], [203, 201, 201]],
    130.25: [[160, 152, 152], [147, 140, 140], [109, 102, 102], [47, 39, 39], [92, 85, 85], [169, 162, 162], [198, 195, 195]],
  };
  for (const [pivot, rows] of Object.entries(reference)) {
    const lut = curveLut(Number(pivot));
    rows.forEach(([b, g, r], k) => assert.deepEqual([...lut.slice(4 * 37 * k, 4 * 37 * k + 3)], [r, g, b], `pivot ${pivot} luma ${37 * k}`));
  }
  assert.equal(NOTCH, 92);
});

test('rounding and HSV follow numpy and OpenCV', () => {
  assert.deepEqual([0.5, 1.5, 2.5, -0.5, 2.4].map(roundEven), [0, 2, 2, -0, 2]);
  assert.deepEqual(hsv(0, 255, 0), [60, 255, 255]);
  assert.deepEqual(hsv(255, 0, 0), [0, 255, 255]);
  assert.deepEqual(hsv(10, 10, 10), [0, 0, 10]);
});

test('pitch luma is the grass median, or the field tone of black-and-white footage', () => {
  const w = 256, h = 144, px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([40, 120, 40, 255], 4 * i);
  assert.equal(pitchLuma(px, w, h), Math.floor(0.299 * 40 + 0.587 * 120 + 0.114 * 40 + 0.5));
  for (let i = 0; i < w * h; i++) px.set([90, 90, 90, 255], 4 * i);
  // numpy.argmax of the 9-wide smoothed histogram: the first bin whose window reaches 90.
  assert.equal(pitchLuma(px, w, h), 86);
  for (let i = 0; i < w * h; i++) px.set([200, 20, 30, 255], 4 * i);
  assert.equal(pitchLuma(px, w, h), null);
});

test('an MP4 written by the muxer demuxes back frame for frame', async () => {
  const avcC = new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x1f, 1, 0, 2, 0x68, 0xee]);
  const samples = Array.from({ length: 30 }, (_, i) => ({ data: new Uint8Array(10 + i).fill(i), pts: Math.round((i * 1e6) / 25), key: i % 10 === 0 }));
  const blob = muxMp4({ width: 320, height: 240, fps: 25, avcC, samples });
  const track = await demux(blob);
  assert.equal(track.codec, 'avc1.64001f');
  assert.deepEqual([track.width, track.height, track.fps], [320, 240, 25]);
  assert.equal(track.samples.length, 30);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  track.samples.forEach((s, i) => {
    assert.equal(s.key, i % 10 === 0);
    assert.equal(s.size, 10 + i);
    assert.ok(bytes.subarray(s.offset, s.offset + s.size).every((b) => b === i));
    assert.equal(s.cts, (i * 90000) / 25);
  });
  // moov comes before mdat (fast start).
  const text = new TextDecoder().decode(bytes.subarray(0, 64));
  assert.ok(text.indexOf('moov') < text.indexOf('mdat') || !text.includes('mdat'));
});

test('stored ZIP entries carry their CRC and bytes', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const zip = new Uint8Array(await (await zipStored([{ name: 'a -- 01.mp4', blob: new Blob(['hello']) }, { name: 'é.mp4', blob: new Blob(['x']) }])).arrayBuffer());
  const v = new DataView(zip.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint32(14, true), crc32(new TextEncoder().encode('hello')));
  assert.equal(new TextDecoder().decode(zip.subarray(30, 41)), 'a -- 01.mp4');
  assert.equal(new TextDecoder().decode(zip.subarray(41, 46)), 'hello');
  assert.equal(v.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(v.getUint16(zip.length - 12, true), 2);
});

test('edit plans apply the service rules', () => {
  const plan = editPlan({ segments: [{ start: 0, end: 2 }, { start: 3, end: 5, transition: { kind: 'dissolve', duration: 0.4 } }] }, 25, 500);
  assert.deepEqual(plan, { ranges: [[0, 50], [75, 125]], joins: [['dissolve', 10]] });
  assert.throws(() => editPlan({ segments: [{ start: 2, end: 3 }, { start: 1, end: 4 }] }, 25, 500), /overlap/);
  assert.throws(() => editPlan({ start: 0, end: 61 }, 25, 2000), /60 seconds/);
  assert.throws(() => editPlan({ segments: [{ start: 0, end: 1 }, { start: 2, end: 3, transition: { kind: 'dissolve', duration: 0.04 } }] }, 25, 500), /transition is too short/);
  assert.throws(() => editPlan({ start: 0, end: 30 }, 25, 500), /outside the video/);
  assert.deepEqual(outputDimensions(1920, 1080, 720), [1280, 720]);
  assert.deepEqual(outputDimensions(1918, 1080, 480), [852, 480]);
  assert.deepEqual(outputDimensions(320, 240, 'original'), [320, 240]);
  assert.throws(() => outputDimensions(320, 240, 480), /larger than the cropped picture/);
});

test('blur weights follow OpenCV kernel sizes', () => {
  const { weights, radius } = gaussianWeights(1.4);
  assert.equal(radius, (Math.round(1.4 * 6 + 1) | 1) >> 1);
  assert.ok(Math.abs(weights.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.equal(gaussianWeights(0).radius, 0);
});

test('a steady caption on the margin is found and masked', () => {
  const aw = 960, ah = 540, [x0, y0, x1, y1] = zoneBox(aw, ah), zw = x1 - x0, zh = y1 - y0;
  const finder = new CaptionFinder(aw, ah);
  const left = Math.round(0.1 * aw) - x0;
  for (let n = 0; n < 80; n++) {
    const mask = new Uint8Array(zw * zh);
    if (n >= 20 && n < 60) for (let y = 20; y < 40; y++) for (let x = left; x < left + 200; x += 2) mask[y * zw + x] = 1;
    // Moving footage: a stroke that never stays put.
    mask[(n % zh) * zw + ((n * 37) % zw)] = 1;
    finder.push(mask);
  }
  const events = finder.events();
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].start, events[0].end], [20, 59]);
  const hider = new CaptionHider(events, aw, ah, 25);
  assert.equal(hider.plan(5), null);
  const plan = hider.plan(40);
  assert.ok(plan && plan.mask.length === 2 * plan.w * plan.h);
  const at = (x, y) => plan.mask[2 * ((y - plan.origin[1]) * plan.w + (x - plan.origin[0]))];
  assert.equal(at(x0 + left + 1, y0 + 30), 255); // gaps between strokes are closed
  assert.equal(at(x0 + left + 400, y0 + 30), 0);
  assert.ok(hider.plan(14), 'the fade-in before the steady caption is covered');
});

test('ellipse dilation grows a point into a disc', () => {
  const w = 21, h = 21, src = new Uint8Array(w * h);
  src[10 * w + 10] = 1;
  const out = dilateEllipse(src, w, h, 5);
  assert.equal(out[10 * w + 15], 1);
  assert.equal(out[5 * w + 10], 1);
  assert.equal(out[6 * w + 6], 0);
  assert.equal(out[10 * w + 16], 0);
});

test('fast caption strokes equal a naive white top-hat', async () => {
  const { strokes } = await import('../browser/captions.js');
  const zw = 97, zh = 31, zone = new Uint8Array(zw * zh * 4);
  let seed = 7;
  for (let i = 0; i < zone.length; i++) zone[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256;
  const gray = Uint8Array.from({ length: zw * zh }, (_, i) => zone[4 * i]);
  const filter = (src, max, r = 5) => {
    const pick = (a, b) => (max ? Math.max(a, b) : Math.min(a, b)), t = new Uint8Array(src.length), o = new Uint8Array(src.length);
    for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) { let v = src[y * zw + x]; for (let k = Math.max(0, x - r); k <= Math.min(zw - 1, x + r); k++) v = pick(v, src[y * zw + k]); t[y * zw + x] = v; }
    for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) { let v = t[y * zw + x]; for (let k = Math.max(0, y - r); k <= Math.min(zh - 1, y + r); k++) v = pick(v, t[k * zw + x]); o[y * zw + x] = v; }
    return o;
  };
  const opened = filter(filter(gray, false), true);
  const want = gray.map((g, i) => (g - opened[i] > 60 && g > 170 && zone[4 * i + 1] < 60 ? 1 : 0));
  assert.deepEqual([...strokes(zone, zw, zh, 540)], [...want]); // 540 lines: an 11 px structuring element
});

/** Letter-like blocks: `count` glyphs of `gh` x `gw` pixels with 1 px holes, `gap` apart, from (x, y). */
function letters(mask, zw, x, y, count, gw, gh, gap) {
  for (let k = 0; k < count; k++) for (let dy = 0; dy < gh; dy++) for (let dx = 0; dx < gw; dx++) {
    const px = x + k * (gw + gap) + dx, py = y + dy;
    if (dx === 0 || dx === gw - 1 || dy === 0 || dy === gh - 1 || dy === gh >> 1) mask[py * zw + px] = 1;
  }
}

test('text is told apart from still lines and blobs', () => {
  const w = 300, h = 80, text = new Uint8Array(w * h), line = new Uint8Array(w * h);
  letters(text, w, 10, 10, 10, 12, 20, 6);
  for (let x = 0; x < w; x++) line[40 * w + x] = line[41 * w + x] = 1;
  assert.equal(textLike(text, w, h, 540), true);
  assert.equal(textLike(line, w, h, 540), false);
});

test('a centred title card is found and hidden through its fades', () => {
  const aw = 640, ah = 480, [x0, y0, x1, y1] = zoneBox(aw, ah, TITLE_ZONE), zw = x1 - x0, zh = y1 - y0;
  const finder = new TitleFinder(aw, ah);
  const cardWidth = 12 * (20 + 8), left = Math.round((aw - cardWidth) / 2) - x0;
  for (let n = 0; n < 80; n++) {
    const mask = new Uint8Array(zw * zh);
    if (n >= 30 && n < 50) { letters(mask, zw, left, 100, 12, 20, 40, 8); letters(mask, zw, left + 60, 160, 8, 20, 40, 8); }
    mask[(n % zh) * zw + ((n * 37) % zw)] = 1;
    finder.push(mask);
  }
  const events = finder.events();
  assert.equal(events.length, 1);
  assert.ok(events[0].title);
  const hider = new CaptionHider(events, aw, ah, 25);
  assert.equal(hider.plan(5), null);
  assert.ok(hider.plan(events[0].start - 15) && hider.plan(events[0].end + 15), 'fades either side are covered');
  const plan = hider.plan(40);
  const at = (x, y) => plan.mask[2 * ((y - plan.origin[1]) * plan.w + (x - plan.origin[0]))];
  assert.equal(at(x0 + left + 10, y0 + 120), 255);
});

test('still shapes in the middle are not title cards', () => {
  const aw = 640, ah = 480, [x0, y0, x1, y1] = zoneBox(aw, ah, TITLE_ZONE), zw = x1 - x0, zh = y1 - y0;
  const finder = new TitleFinder(aw, ah);
  for (let n = 0; n < 60; n++) {
    const mask = new Uint8Array(zw * zh);
    for (let a = 0; a < 2000; a++) { // a centre circle under a still camera
      const x = Math.round(aw / 2 - x0 + 80 * Math.cos(a)), y = Math.round(ah / 2 - y0 + 80 * Math.sin(a));
      mask[y * zw + x] = mask[y * zw + x + 1] = 1;
    }
    finder.push(mask);
  }
  assert.deepEqual(finder.events(), []);
});

test('a title card after still clutter is still found (Van Basten)', () => {
  const aw = 640, ah = 480, [x0, y0, x1, y1] = zoneBox(aw, ah, TITLE_ZONE), zw = x1 - x0, zh = y1 - y0;
  const finder = new TitleFinder(aw, ah);
  const cardWidth = 12 * (20 + 8), left = Math.round((aw - cardWidth) / 2) - x0;
  for (let n = 0; n < 90; n++) {
    const mask = new Uint8Array(zw * zh);
    if (n < 70) for (let x = 10; x < zw - 10; x += 3) mask[20 * zw + x] = mask[21 * zw + x] = 1; // still ad board edge
    if (n >= 30 && n < 70) { letters(mask, zw, left, 100, 12, 20, 40, 8); letters(mask, zw, left + 60, 160, 8, 20, 40, 8); }
    finder.push(mask);
  }
  const events = finder.events();
  assert.equal(events.length, 1);
  assert.ok(Math.abs(events[0].start - 30) <= 2);
  assert.ok(events[0].box[1] >= 90, 'the box holds the letters, not the ad board');
});

test('a still crowd of light speckles is not a title card', () => {
  const aw = 640, ah = 480, [x0, y0, x1, y1] = zoneBox(aw, ah, TITLE_ZONE), zw = x1 - x0, zh = y1 - y0;
  const finder = new TitleFinder(aw, ah);
  let seed = 3;
  const rand = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const spots = Array.from({ length: 150 }, () => [10 + rand(zw - 20), 5 + rand(zh - 50), 18 + rand(12)]);
  for (let n = 0; n < 60; n++) {
    const mask = new Uint8Array(zw * zh);
    for (const [x, y, len] of spots) for (let dy = 0; dy < len; dy++) mask[(y + dy) * zw + x] = mask[(y + dy) * zw + x + 1] = 1;
    finder.push(mask);
  }
  assert.deepEqual(finder.events(), []);
});

test('a one-off caption is filled as a box reaching above its white line', () => {
  const aw = 640, ah = 480, [x0, y0, x1, y1] = zoneBox(aw, ah), zw = x1 - x0, zh = y1 - y0;
  const finder = new CaptionFinder(aw, ah);
  for (let n = 0; n < 60; n++) {
    const mask = new Uint8Array(zw * zh);
    if (n >= 10 && n < 50) letters(mask, zw, 150, 60, 14, 8, 12, 3); // "Real Madrid" at x 0.3; its tinted name line above is not found
    finder.push(mask);
  }
  const events = finder.events();
  assert.equal(events.length, 1);
  assert.ok(events[0].box && events[0].box[1] < 60 - 12, 'the box reaches above the found line');
  const plan = new CaptionHider(events, aw, ah, 25).plan(30);
  const at = (x, y) => plan.mask[2 * ((y - plan.origin[1]) * plan.w + (x - plan.origin[0]))];
  assert.equal(at(x0 + 160, y0 + 45), 255); // where the name line would be
});
