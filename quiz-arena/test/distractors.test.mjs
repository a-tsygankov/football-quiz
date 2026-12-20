import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Catalog, suggestEntities, estimateDifficulty, splitTeams, ENTITY_KINDS} from '../app/distractors.js';
import {emptyDraft, leakWarnings} from '../app/authoring.js';

const seed = JSON.parse(readFileSync(new URL('../data/entities.json', import.meta.url), 'utf8'));
const rules = JSON.parse(readFileSync(new URL('../rules/distractors.json', import.meta.url), 'utf8'));
const catalog = new Catalog(seed.entities);
const byName = n => catalog.find(n);

test('seed catalog is well formed', () => {
  assert.equal(seed.format, 'football-quiz/entities');
  const ids = new Set();
  for (const e of seed.entities) {
    assert.ok(!ids.has(e.id), e.id); ids.add(e.id);
    if (e.type === 'player') {
      assert.match(e.position, /^(GK|DF|MF|FW)$/);
      for (const t of e.teams) assert.ok(catalog.find(t, 'team'), `${e.name}: unknown team ${t}`);
    } else assert.match(e.kind, /^(club|national)$/);
  }
  assert.ok(seed.entities.filter(e => e.type === 'player').length >= 150);
});

test('catalog finds names without accents and by alias', () => {
  assert.equal(byName('kylian mbappe').name, 'Kylian Mbappé');
  assert.equal(byName('R9').name, 'Ronaldo Nazário');
  assert.equal(catalog.find('Nobody Atall'), null);
});

test('scorer options: same era and position, never the answer, at most one from the match teams', () => {
  const r = suggestEntities(catalog, rules, {correct: 'Dennis Bergkamp', kind: 'scorer', year: 1998, matchTeams: ['Netherlands', 'Argentina']});
  assert.equal(r.picks.length, 3);
  for (const p of r.picks) {
    assert.notEqual(p.label, 'Dennis Bergkamp');
    const e = byName(p.label);
    assert.ok(e.active[0] <= 1998 && 1998 <= (e.active[1] ?? 9999), `${p.label} active in 1998`);
    assert.ok(p.rules.includes('same-era'));
  }
  assert.ok(r.picks.filter(p => p.rules.includes('match-team')).length <= 1);
});

test('goalkeeper questions only offer goalkeepers', () => {
  const r = suggestEntities(catalog, rules, {correct: 'Gordon Banks', kind: 'goalkeeper', year: 1970});
  assert.ok(r.picks.length >= 1);
  for (const p of r.picks) assert.equal(byName(p.label).position, 'GK');
});

test('excluded labels and disabled rules are respected', () => {
  const first = suggestEntities(catalog, rules, {correct: 'Lionel Messi', kind: 'scorer', year: 2022});
  const again = suggestEntities(catalog, rules, {correct: 'Lionel Messi', kind: 'scorer', year: 2022, exclude: [first.picks[0].label]});
  assert.ok(!again.picks.some(p => p.label === first.picks[0].label));
  const off = {...rules, rules: rules.rules.map(r => r.id === 'same-era' ? {...r, enabled: false} : r)};
  const r = suggestEntities(catalog, off, {correct: 'Lionel Messi', kind: 'scorer', year: 2022});
  for (const p of r.picks) assert.ok(!p.rules.includes('same-era'));
});

test('unknown answers explain themselves', () => {
  const r = suggestEntities(catalog, rules, {correct: 'Someone Local', kind: 'scorer'});
  assert.deepEqual(r.picks, []);
  assert.match(r.problem, /not in the player catalog/);
});

test('team pairs keep every team in exactly two options', () => {
  const r = suggestEntities(catalog, rules, {correct: 'Netherlands v Argentina', kind: 'teams'});
  assert.equal(r.picks.length, 3);
  const options = ['Netherlands v Argentina', ...r.picks.map(p => p.label)];
  const counts = {};
  for (const o of options) for (const t of splitTeams(o)) counts[t] = (counts[t] ?? 0) + 1;
  for (const [team, n] of Object.entries(counts)) assert.equal(n, 2, team);
  for (const o of options) for (const t of splitTeams(o)) assert.equal(byName(t).kind, 'national');
});

test('single-team options stay clubs for clubs, same country first', () => {
  const r = suggestEntities(catalog, rules, {correct: 'Arsenal', kind: 'winner'});
  for (const p of r.picks) { const t = byName(p.label); assert.equal(t.kind, 'club'); assert.equal(t.country, 'England'); }
});

test('a Wikidata club (country United Kingdom) still matches English clubs', () => {
  const c = new Catalog([...seed.entities, {id: 'team:arsenal', type: 'team', name: 'Arsenal', aliases: ['Arsenal F.C.'], kind: 'club', country: 'United Kingdom', fame: 5, wikidata: 'Q9617'}]);
  const r = suggestEntities(c, rules, {correct: 'Arsenal F.C.', kind: 'winner'});
  assert.equal(r.picks.length, 3);
  for (const p of r.picks) assert.ok(p.rules.includes('same-country'), p.label);
});

test('the local cache overrides the seed by id', () => {
  const c = new Catalog([...seed.entities, {...seed.entities[0], fame: 1, aliases: ['The Iceman']}]);
  assert.equal(c.find('The Iceman').name, seed.entities[0].name);
});

test('difficulty hint moves with fame and closeness', () => {
  const famous = estimateDifficulty(3, byName('Lionel Messi'), [], catalog);
  assert.equal(famous.difficulty, 2);
  const close = estimateDifficulty(3, byName('Rinat Dasayev'), [{rules: ['a', 'b', 'c']}, {rules: ['a', 'b', 'c']}], catalog);
  assert.equal(close.difficulty, 4);
  assert.ok(ENTITY_KINDS.includes('teams'));
});

test('leak check: winner options naming both teams, intro naming the scorer', () => {
  const d = emptyDraft('goal', 'x');
  const set = (kind, value) => { const f = d.facts.find(x => x.kind === kind); if (f) f.value = value; else d.facts.push({kind, value, source: '', verified: true}); };
  set('scorer', 'Dennis Bergkamp'); set('teams', 'Netherlands v Argentina'); set('winner', 'Netherlands'); set('year', '1998');
  d.intro = 'Dennis Bergkamp at his best.';
  d.questions = [
    {kind: 'scorer', prompt: 'Who scored?', difficulty: 3, optional: false, wrong: []},
    {kind: 'teams', prompt: 'Which teams played?', difficulty: 2, optional: false, wrong: [{label: 'Netherlands v Brazil', source: 'designer'}, {label: 'Germany v Argentina', source: 'designer'}, {label: 'Germany v Brazil', source: 'designer'}]},
    {kind: 'winner', prompt: 'Who won?', difficulty: 1, optional: false, wrong: [{label: 'Argentina', source: 'studio'}, {label: 'Draw', source: 'studio'}]},
    {kind: 'year', prompt: 'Which year?', difficulty: 2, optional: false, wrong: []},
    {kind: 'competition', prompt: 'Which competition?', difficulty: 2, optional: false, wrong: [{label: '1998 World Cup', source: 'designer'}]},
  ];
  const w = leakWarnings(d);
  assert.ok(w.some(x => /intro names the answer to "Who scored\?"/.test(x)), w.join('\n'));
  assert.ok(w.some(x => /"Who won\?" list both teams/.test(x)), w.join('\n'));
  assert.ok(w.some(x => /option of "Which competition\?" contains the answer to "Which year\?"/.test(x)), w.join('\n'));
  assert.ok(!w.some(x => /contains the answer to "Who won\?"/.test(x)), 'naming teams does not leak the winner');
  d.intro = 'Bergkamp at his best.';
  assert.ok(leakWarnings(d).some(x => /intro names the answer to "Who scored\?"/.test(x)), 'surname alone');
  d.intro = ''; d.questions = d.questions.slice(0, 2);
  assert.deepEqual(leakWarnings(d), []);
});

test('leak check: a team in every pair option', () => {
  const d = emptyDraft('goal', 'x');
  d.facts.find(f => f.kind === 'teams').value = 'Arsenal v Chelsea';
  d.questions = [{kind: 'teams', prompt: 'Which teams?', difficulty: 2, optional: false, wrong: ['Arsenal v Everton', 'Arsenal v Fulham', 'Arsenal v Leeds United'].map(label => ({label, source: 'designer'}))}];
  assert.ok(leakWarnings(d).some(x => /includes Arsenal/.test(x)));
});
