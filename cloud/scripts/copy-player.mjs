// Copies the Quiz Arena player into public/quiz/ and the Clip Studio editor into public/studio/
// for Workers static assets, and records the UI versions and build the Worker reports at
// /quiz/version.json and /studio/editor-version.json.
import {cpSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

const quiz = new URL('../../quiz-arena/', import.meta.url);
const out = new URL('../public/quiz/', import.meta.url);
const FILES = ['index.html', 'party.html', 'quiz.css', 'quiz.webmanifest', 'quiz-worker.js', 'quiz-192.png', 'quiz-512.png',
  'app/main.js', 'app/pack.js', 'app/scoring.js', 'app/version.js', 'app/protocol.js',
  'app/room.js', 'app/shell.js', 'app/party.js',
  // The online studio's quiz panel and what it imports.
  'app/studio/panel.js', 'app/studio/history.js', 'app/authoring.js', 'app/distractors.js'];
const studio = new URL('../../clip-studio/', import.meta.url);
const studioOut = new URL('../public/studio/', import.meta.url);
const STUDIO_FILES = ['editor.css', 'editor.js', 'timeline.js', 'answer.js', 'editor-worker.js', 'editor-192.png', 'editor-512.png',
  ...['media', 'mp4', 'decode', 'gl', 'night', 'captions', 'mux', 'zip', 'preview'].map(m => `browser/${m}.js`)];

rmSync(new URL('../public/', import.meta.url), {recursive: true, force: true});
for (const f of FILES) {
  mkdirSync(new URL('.', new URL(f, out)), {recursive: true});
  cpSync(new URL(f, quiz), new URL(f, out));
}
for (const f of STUDIO_FILES) {
  mkdirSync(new URL('.', new URL(f, studioOut)), {recursive: true});
  cpSync(new URL(f, studio), new URL(f, studioOut));
}
// The same editor, told it runs online: no service renderer, YouTube links go through the author's computer, and a sign-in.
const page = readFileSync(new URL('index.html', studio), 'utf8');
if (!page.includes('data-host="local"')) throw new Error('clip-studio/index.html lost its data-host="local" marker');
writeFileSync(new URL('index.html', studioOut), page.replace('data-host="local"', 'data-host="cloud"').replace('<title>Clip Studio</title>', '<title>Clip Studio online</title>'));
// Its own install identity and scope, so it never takes over the local editor or Quiz Arena.
const manifest = JSON.parse(readFileSync(new URL('editor.webmanifest', studio), 'utf8'));
writeFileSync(new URL('editor.webmanifest', studioOut), JSON.stringify({
  ...manifest, id: '/studio/', name: 'Clip Studio online', short_name: 'Clip Studio', start_url: '/studio/', scope: '/studio/',
  icons: manifest.icons.map(i => ({...i, src: '/studio/' + i.src.replace(/^\//, '')})),
}, null, 1));
const editor = readFileSync(new URL('app.py', studio), 'utf8').match(/^EDITOR_VERSION = '([^']+)'/m)?.[1];
if (!editor) throw new Error('EDITOR_VERSION not found in clip-studio/app.py');
const ui = JSON.parse(readFileSync(new URL('package.json', quiz), 'utf8')).version;
let build = process.env.GITHUB_SHA || '';
if (!build) {
  try { build = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(); } catch { build = 'local'; }
}
mkdirSync(new URL('../src/generated/', import.meta.url), {recursive: true});
writeFileSync(new URL('../src/generated/ui-version.ts', import.meta.url),
  `// Written by scripts/copy-player.mjs at build time. Do not edit.\nexport const UI_VERSION = '${ui}';\nexport const BUILD = '${build.slice(0, 12)}';\nexport const EDITOR_VERSION = '${editor}';\n`);
console.log(`Copied Quiz Arena ${ui} into public/quiz/ and Clip Studio ${editor} into public/studio/ (build ${build.slice(0, 12)})`);
