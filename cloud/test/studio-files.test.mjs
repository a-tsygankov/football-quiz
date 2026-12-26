// The online Clip Studio is a copy of clip-studio/ made at build time from a list of files. A file
// the editor starts to use but the list misses would work on the local service and answer 404
// online, so every file the page loads must be in the copy, in the offline shell, and trigger a deploy.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';

const SITE = 'https://quiz.test';
const pub = new URL('../public', import.meta.url);
const read = path => readFileSync(new URL(pub.href + path), 'utf8');

/** Same-site script and style addresses in the page, then every module they import, without ?v=. */
function loaded() {
  const files = new Set(), queue = [];
  const add = (ref, from) => {
    if (!/^[\w./-]+\.\w+(\?[^\s]*)?$/.test(ref)) return; // the word "from" in a sentence, not a file
    const url = new URL(ref, SITE + from);
    if (url.origin !== SITE || files.has(url.pathname)) return;
    files.add(url.pathname);
    if (url.pathname.endsWith('.js') && existsSync(new URL(pub.href + url.pathname))) queue.push(url.pathname);
  };
  const html = read('/studio/index.html');
  for (const [, ref] of html.matchAll(/<(?:script|link|img)\b[^>]*?\s(?:src|href)="([^"#]+)"/g)) add(ref, '/studio/');
  for (let path; (path = queue.pop());) {
    const code = read(path);
    for (const [, ref] of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"'\n]+)["']/g)) add(ref, path);
    // The editor loads modules with a version added: import("./browser/media.js?v=" + …)
    for (const [, ref] of code.matchAll(/["'](\.\/[\w./-]+\.js)\?v=/g)) add(ref, path);
    for (const [, ref] of code.matchAll(/serviceWorker\s*\.register\(\s*["']([^"'?]+)/g)) add(ref, '/studio/');
  }
  return [...files];
}

test('every file the online editor loads is part of the build', () => {
  const files = loaded();
  // Guards the scan itself: these are reached through the page, a dynamic import and a static one.
  for (const known of ['/studio/editor.js', '/studio/browser/media.js', '/studio/browser/mux.js', '/quiz/app/studio/panel.js'])
    assert.ok(files.includes(known), `the scan no longer finds ${known}`);
  const missing = files.filter(f => !existsSync(new URL(pub.href + f)));
  assert.deepEqual(missing, [], 'add these to cloud/scripts/copy-player.mjs');
});

test('the offline shell holds every editor file', () => {
  const worker = read('/studio/editor-worker.js');
  const missing = loaded().filter(f => f.startsWith('/studio/') && f !== '/studio/editor-worker.js' && !worker.includes(f.split('/').pop()));
  assert.deepEqual(missing, [], 'add these to SHELL or MODULES in clip-studio/editor-worker.js');
});

test('a change to any editor file deploys the online studio', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/deploy-cloud.yml', import.meta.url), 'utf8');
  const globs = [...workflow.match(/paths: \[(.+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  const matches = (glob, path) => new RegExp('^' + glob.split('**').map(p => p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$').test(path);
  const sources = loaded().map(f => f.replace(/^\/studio\//, 'clip-studio/').replace(/^\/quiz\//, 'quiz-arena/'));
  const missing = sources.filter(path => !globs.some(g => matches(g, path)));
  assert.deepEqual(missing, [], 'add these to paths in .github/workflows/deploy-cloud.yml');
});
