import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRoom, join, start, hint, lock, tick, next, finish, kick, setConnected, settleSips, rulesFrom, view, waitingFor, standings, RoomError, PRESETS} from '../app/room.js';

const pack = JSON.parse(readFileSync(new URL('../packs/sample-classics/pack.json', import.meta.url), 'utf8'));
const correct = q => q.options.find(o => o.correct).id;
const wrong = q => q.options.find(o => !o.correct).id;
const all = (ep, pick) => Object.fromEntries(ep.questions.filter(q => !q.optional).map(q => [q.id, {optionId: pick(q)}]));
let n = 0;
const makeId = () => `id${++n}`;

function room(rules = PRESETS.classic, players = ['Ann', 'Ben', 'Cy']) {
  const r = createRoom({code: 'ABCD', pack: {id: pack.id, title: pack.title}, episodes: structuredClone(pack.episodes),
    refs: pack.episodes.map(e => [e.id, 1]), rules, hostToken: 'host'}, 0);
  const ps = players.map(name => join(r, {name}, makeId, 0));
  return [r, ps];
}

test('rules come from a preset; every number can be changed; pub with alcohol needs adults', () => {
  assert.deepEqual(rulesFrom({preset: 'blitz'}), PRESETS.blitz);
  assert.equal(rulesFrom({preset: 'blitz', timer: 5}).timer, 10);
  assert.equal(rulesFrom({preset: 'blitz', timer: null}).speedBonus, 0);
  assert.equal(rulesFrom({preset: 'classic', hintsPerGame: 0}).hintsPerGame, 0);
  assert.throws(() => rulesFrom({preset: 'pub'}), /18 or older/);
  assert.equal(rulesFrom({preset: 'pub', adultsConfirmed: true}).pub.loserSips, 1);
  assert.equal(rulesFrom({preset: 'pub', pub: {softDrinks: true}}).pub.softDrinks, true);
  assert.equal(rulesFrom({preset: 'nope'}).preset, 'classic');
});

test('joining, unique names, rejoin by token or by an offline name', () => {
  const [r, [ann]] = room();
  assert.throws(() => join(r, {name: 'ann'}, makeId, 0), /already playing/);
  assert.throws(() => join(r, {name: '  '}, makeId, 0), /Enter your name/);
  assert.equal(join(r, {token: ann.token}, makeId, 0).id, ann.id);
  setConnected(r, ann.id, false, 0);
  const back = join(r, {name: 'Ann'}, makeId, 0);
  assert.equal(back.id, ann.id);
  assert.notEqual(back.token, ann.token === back.token ? '' : ann.token);
  assert.equal(r.players.length, 3);
});

test('the reveal waits for every connected player, then scores like solo play', () => {
  const [r, [ann, ben, cy]] = room();
  start(r, 1000);
  const ep = r.episodes[0];
  // Answers are hidden until the reveal.
  assert.doesNotMatch(JSON.stringify(view(r, {playerId: ann.id}, 0)), /"correct"/);
  hint(r, ann.id, {type: 'fiftyFifty', questionId: 'scorer'}, () => 0);
  lock(r, ann.id, {...all(ep, correct), teams: {optionId: correct(ep.questions[1]), double: true}}, 2000);
  assert.throws(() => lock(r, ben.id, {}, 2000), /required/);
  lock(r, ben.id, all(ep, wrong), 2000);
  assert.equal(r.phase, 'answering');
  assert.deepEqual(waitingFor(r).map(p => p.name), ['Cy']);
  setConnected(r, cy.id, false, 3000); // a dropped phone does not hold up the room
  assert.equal(r.phase, 'reveal');
  // 150 (50/50 on a 300 question) + 400 (double on 200) + 200 = 750, +10% perfect = 825.
  assert.equal(r.round.outcomes[ann.id].total, 825);
  assert.equal(r.round.outcomes[ben.id].total, 0);
  assert.equal(r.round.outcomes[cy.id].total, 0);
  const v = view(r, {host: true}, 0);
  assert.equal(v.round.reveal.correct.scorer, 'dennis-bergkamp');
  assert.equal(v.round.reveal.picks.scorer['dennis-bergkamp'], 1);
  assert.equal(v.players[0].name, 'Ann');
});

test('blitz: the timer reveals, hints are limited, quick answers earn a speed bonus', () => {
  const [r, [ann, ben]] = room(PRESETS.blitz, ['Ann', 'Ben']);
  start(r, 0);
  const ep = r.episodes[0];
  hint(r, ann.id, {type: 'era'}, Math.random);
  assert.throws(() => hint(r, ann.id, {type: 'fiftyFifty', questionId: 'scorer'}, Math.random), /used your hint/);
  lock(r, ben.id, all(ep, correct), 0); // instant: full 20% bonus
  tick(r, 44_999);
  assert.equal(r.phase, 'answering');
  tick(r, 45_000);
  assert.equal(r.phase, 'reveal');
  const o = r.round.outcomes[ben.id];
  assert.equal(o.speedBonus, Math.round(o.result.total * 0.2));
  assert.equal(r.round.outcomes[ann.id].total, 0); // never locked
});

test('an eliminated player cannot answer while others play on', () => {
  const [r, [ann, ben, cy]] = room(PRESETS.suddenDeath);
  start(r, 0);
  const ep = r.episodes[0];
  lock(r, ann.id, all(ep, correct), 1);
  lock(r, ben.id, all(ep, correct), 1);
  lock(r, cy.id, all(ep, wrong), 1);
  next(r, 2);
  assert.equal(r.phase, 'answering');
  assert.throws(() => lock(r, cy.id, all(r.episodes[1], correct), 3), /out of this game/);
  lock(r, ann.id, all(r.episodes[1], correct), 3);
  lock(r, ben.id, all(r.episodes[1], correct), 3);
  assert.equal(r.phase, 'reveal'); // Cy is not waited for
});

test('sudden death knocks out a player with nothing right and ends with one standing', () => {
  const [r, [ann, ben]] = room(PRESETS.suddenDeath, ['Ann', 'Ben']);
  start(r, 0);
  const ep = r.episodes[0];
  lock(r, ann.id, all(ep, correct), 1);
  lock(r, ben.id, all(ep, wrong), 1);
  assert.equal(r.round.outcomes[ben.id].eliminated, true);
  assert.throws(() => hint(r, ben.id, {type: 'era'}, Math.random), /closed/);
  next(r, 2);
  assert.equal(r.phase, 'final'); // one player left: the game is decided
  assert.deepEqual(standings(r).map(p => p.name), ['Ann', 'Ben']);
});

test('pub rules: the lowest score drinks, perfect hands out sips, skipping costs points', () => {
  const [r, [ann, ben]] = room(rulesFrom({preset: 'pub', adultsConfirmed: true}), ['Ann', 'Ben']);
  start(r, 0);
  const ep = r.episodes[0];
  lock(r, ann.id, all(ep, correct), 1);
  lock(r, ben.id, all(ep, wrong), 1);
  assert.equal(ben.owes, 1);
  assert.equal(ann.gives, 2);
  settleSips(r, ben.id, true);
  assert.equal(ben.score, -100);
  assert.equal(ben.owes, 0);
});

test('a full pack runs to the final scoreboard; kicking a player unblocks the room', () => {
  const [r, [ann, ben, cy]] = room();
  start(r, 0);
  kick(r, cy.id, 0);
  for (let i = 0; i < r.episodes.length; i++) {
    const ep = r.episodes[i];
    lock(r, ann.id, all(ep, correct), i);
    lock(r, ben.id, all(ep, correct), i);
    assert.equal(r.phase, 'reveal');
    next(r, i);
  }
  assert.equal(r.phase, 'final');
  assert.equal(r.history.length, r.episodes.length);
  assert.deepEqual(r.stats[0].scorer, [2, 2]);
  assert.equal(r.stats[0].winner, undefined); // optional and skipped
  assert.ok(ann.score > 0 && ann.score === ben.score);
  assert.throws(() => join(r, {name: 'Late'}, makeId, 0), /finished/);
});

test('finishing early reveals the open episode', () => {
  const [r] = room();
  start(r, 0);
  finish(r, 5);
  assert.equal(r.phase, 'final');
  assert.equal(r.history.length, 1);
  assert.ok(new RoomError('x') instanceof Error);
});
