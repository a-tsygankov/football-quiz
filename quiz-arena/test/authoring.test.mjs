import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeCorrect, addQuestion, answerProblem, answerRange, newQuestionKinds, emptyDraft, generateQuestions, suggest, draftProblems, toEpisode, fromEpisode, upsertEpisode, emptyPack, factKindsFor, TEMPLATES} from '../app/authoring.js';
import {validatePack} from '../app/pack.js';

function filled() {
  const d = emptyDraft('goal', 'bergkamp-1998');
  const set = (kind, value) => {
    const f = d.facts.find(x => x.kind === kind) ?? (d.facts.push({kind, value: '', source: '', verified: false}), d.facts.at(-1));
    Object.assign(f, {value, verified: true, source: 'https://example.org'});
  };
  set('scorer', 'Dennis Bergkamp');
  set('teams', 'Netherlands v Argentina');
  set('year', '1998');
  set('winner', 'Netherlands');
  set('competition', 'FIFA World Cup');
  d.reveal = 'Bergkamp, 90th minute.';
  return d;
}

test('every event type has required questions and offers their facts', () => {
  for (const [type, templates] of Object.entries(TEMPLATES)) {
    assert.ok(templates.some(t => !t.optional), type);
    for (const t of templates) assert.ok(factKindsFor(type).includes(t.kind), `${type} ${t.kind}`);
  }
});

test('questions come from filled facts, in template order', () => {
  const d = generateQuestions(filled());
  assert.deepEqual(d.questions.map(q => q.kind), ['scorer', 'teams', 'year', 'winner', 'competition']);
  assert.equal(d.questions[0].prompt, 'Who scored?');
});

test('the answer video is the chosen range, else the clip with 2 s around it', () => {
  assert.deepEqual(answerRange({start: 5, end: 12}, null, 30), {start: 3, end: 14});
  assert.deepEqual(answerRange({start: 1, end: 29}, undefined, 30), {start: 0, end: 30});
  assert.deepEqual(answerRange({start: 5, end: 12}, {start: 20, end: 24}, 30), {start: 20, end: 24});
  assert.deepEqual(answerRange({start: 5, end: 12}, {file: 'Replay', start: 0, end: 4}, 30), {file: 'Replay', start: 0, end: 4});
  // Clips near the 60 s limit get less, so that they can still be saved.
  for (const length of [56, 58.04, 59.96, 60]) assert.equal(answerProblem(answerRange({start: 10, end: 10 + length}, null, 90), 90), null, `${length} s`);
  assert.equal(answerRange({start: 10, end: 70}, null, 90).start, 10);
  assert.equal(answerProblem({start: 20, end: 24}, 30), null);
  assert.equal(answerProblem({start: 0, end: 60}, 90), null);
  for (const [range, message] of [[{start: null, end: 4}, /Set the start/], [{start: 20, end: 31}, /outside/], [{start: -1, end: 3}, /outside/], [{start: 4, end: 4}, /ends before/], [{start: 0, end: 62}, /longer than 60/]])
    assert.match(answerProblem(range, 90 - (range.end === 31 ? 60 : 0)), message);
});

test('choosing another answer swaps it with the fact, which must be checked again', () => {
  const d = generateQuestions(filled()), i = d.questions.findIndex(q => q.kind === 'year');
  const old = d.facts.find(f => f.kind === 'year').value, label = d.questions[i].wrong[1].label;
  const next = makeCorrect(d, i, 1);
  assert.deepEqual(next.facts.find(f => f.kind === 'year'), {kind: 'year', value: label, source: '', verified: false});
  assert.equal(next.questions[i].wrong[1].label, old);
  assert.equal(d.facts.find(f => f.kind === 'year').value, old, 'the draft before is untouched');
  assert.equal(makeCorrect({...d, questions: [{...d.questions[i], wrong: []}]}, 0, 2).questions[0].wrong.length, 0, 'an empty option cannot be the answer');
});

test('a question can be added for any fact, once', () => {
  const d = generateQuestions(filled());
  assert.ok(newQuestionKinds(d).includes('venue') && !newQuestionKinds(d).includes('scorer'));
  const more = addQuestion(d, 'venue');
  assert.equal(more.questions.at(-1).prompt, 'Where was it played?');
  assert.equal(more.questions.at(-1).optional, true);
  assert.equal(more.facts.filter(f => f.kind === 'venue').length, 1);
  assert.equal(d.questions.length, 5, 'the draft before is untouched');
  assert.equal(addQuestion(more, 'venue'), more);
  assert.ok(draftProblems(more).some(p => p.includes('Where was it played?')), 'it still needs its fact and options');
  assert.equal(addQuestion(emptyDraft('save'), 'goalkeeper').questions[0].prompt, 'Who is the goalkeeper?');
});

test('generating again keeps the designer edits', () => {
  const d = generateQuestions(filled());
  d.questions[0].prompt = 'Who finished it?';
  d.questions[0].wrong = [{label: 'Patrick Kluivert', source: 'designer', locked: true}];
  const again = generateQuestions(d);
  assert.equal(again.questions[0].prompt, 'Who finished it?');
  assert.deepEqual(again.questions[0].wrong, [{label: 'Patrick Kluivert', source: 'designer', locked: true}]);
  assert.equal(again.questions.length, 5);
});

test('years follow the tournament cycle, otherwise neighbouring years', () => {
  assert.deepEqual(suggest(filled(), 'year').map(o => o.label), ['1994', '2002', '1990', '2006']);
  const league = filled();
  league.facts.find(f => f.kind === 'competition').value = 'Premier League';
  assert.deepEqual(suggest(league, 'year').slice(0, 3).map(o => o.label), ['1997', '1999', '1996']);
  assert.deepEqual(suggest(league, 'year')[0].rules, ['same-era']);
});

test('winner and score suggestions come from the match', () => {
  const d = generateQuestions(filled());
  assert.deepEqual(d.questions.find(q => q.kind === 'winner').wrong.map(o => o.label), ['Argentina', 'Draw', 'Netherlands, on penalties']);
  const s = filled();
  Object.assign(s.facts.find(f => f.kind === 'final-score'), {value: '2–1', verified: true});
  assert.deepEqual(suggest(s, 'final-score').slice(0, 3).map(o => o.label), ['1–2', '3–1', '2–2']);
});

test('player questions wait for the designer', () => {
  const d = generateQuestions(filled());
  assert.deepEqual(d.questions[0].wrong, []);
  assert.match(draftProblems(d).join(' '), /"Who scored\?" needs 3 wrong options/);
});

test('problems name what to fix', () => {
  const d = emptyDraft('save');
  const problems = draftProblems(d).join(' ');
  assert.match(problems, /short id/);
  assert.match(problems, /reveal line/);
  assert.match(problems, /at least one question/);
  const unverified = filled();
  unverified.facts[0].verified = false;
  assert.match(draftProblems(unverified).join(' '), /Tick "verified" for Scorer/);
  const dup = generateQuestions(filled());
  dup.questions[0].wrong = ['Dennis Bergkamp', 'A', 'B'].map(label => ({label, source: 'designer'}));
  assert.match(draftProblems(dup).join(' '), /same text/);
});

test('a complete draft becomes a valid pack episode and back', () => {
  const d = generateQuestions(filled());
  d.questions[0].wrong = ['Patrick Kluivert', 'Marc Overmars', 'Gabriel Batistuta'].map(label => ({label, source: 'designer', locked: true}));
  d.questions[1].wrong = ['Netherlands v Brazil', 'Argentina v England', 'Netherlands v Mexico'].map(label => ({label, source: 'designer'}));
  d.questions[4].wrong = ['UEFA European Championship', 'Copa América', 'Olympic football tournament'].map(label => ({label, source: 'designer'}));
  assert.deepEqual(draftProblems(d), []);
  const ep = toEpisode(d);
  assert.equal(ep.media.redacted, 'media/bergkamp-1998-redacted.mp4');
  assert.equal(ep.facts.find(f => f.kind === 'year').value, 1998);
  const year = ep.questions.find(q => q.kind === 'year');
  assert.equal(year.factId, 'year');
  assert.deepEqual(year.options.map(o => [o.label, o.correct, o.source]), [['1998', true, 'designer'], ['1994', false, 'studio'], ['2002', false, 'studio'], ['1990', false, 'studio']]);
  assert.deepEqual(year.options[1].rules, ['tournament-cycle']);
  const pack = upsertEpisode(emptyPack('my-pack', 'Mine'), ep);
  assert.deepEqual(validatePack(pack), []);
  assert.equal(upsertEpisode(pack, {...ep, reveal: 'changed'}).episodes.length, 1);
  const back = fromEpisode(ep);
  assert.deepEqual(back.questions.map(q => q.kind), d.questions.map(q => q.kind));
  assert.deepEqual(toEpisode(back), ep);
});

test('option ids stay unique when labels slug alike', () => {
  const d = generateQuestions(filled());
  d.questions = [d.questions[0]];
  d.questions[0].wrong = ['Dennis-Bergkamp!', 'dennis bergkamp jr', 'X'].map(label => ({label, source: 'designer'}));
  const ids = toEpisode(d).questions[0].options.map(o => o.id);
  assert.equal(new Set(ids).size, 4);
});
