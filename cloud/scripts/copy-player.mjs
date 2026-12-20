// Copies the Quiz Arena player into public/quiz/ for Workers static assets, and
// records the UI version and build the Worker reports at /quiz/version.json.
import {cpSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

const quiz = new URL('../../quiz-arena/', import.meta.url);
const out = new URL('../public/quiz/', import.meta.url);
const FILES = ['index.html', 'party.html', 'quiz.css', 'quiz.webmanifest', 'quiz-worker.js', 'quiz-192.png', 'quiz-512.png',
  'app/main.js', 'app/pack.js', 'app/scoring.js', 'app/version.js', 'app/protocol.js',
  'app/room.js', 'app/shell.js', 'app/party.js'];

rmSync(new URL('../public/', import.meta.url), {recursive: true, force: true});
for (const f of FILES) {
  mkdirSync(new URL('.', new URL(f, out)), {recursive: true});
  cpSync(new URL(f, quiz), new URL(f, out));
}
const ui = JSON.parse(readFileSync(new URL('package.json', quiz), 'utf8')).version;
let build = process.env.GITHUB_SHA || '';
if (!build) {
  try { build = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(); } catch { build = 'local'; }
}
mkdirSync(new URL('../src/generated/', import.meta.url), {recursive: true});
writeFileSync(new URL('../src/generated/ui-version.ts', import.meta.url),
  `// Written by scripts/copy-player.mjs at build time. Do not edit.\nexport const UI_VERSION = '${ui}';\nexport const BUILD = '${build.slice(0, 12)}';\n`);
console.log(`Copied Quiz Arena ${ui} (build ${build.slice(0, 12)}) into public/quiz/`);
