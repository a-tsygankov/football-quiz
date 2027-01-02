import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyAiIntro, factNeed, revealFromFacts, syncReveal, applyAiFacts, isUntouched, isOnline, waitingClips, makeCorrect, addQuestion, answerProblem, answerRange, newQuestionKinds, removeQuestion, restoreQuestion, skippedKinds, emptyDraft, generateQuestions, suggest, draftProblems, toEpisode, fromEpisode, upsertEpisode, emptyPack, factKindsFor, TEMPLATES} from '../app/authoring.js';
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

const told = d => draftProblems(d).map(p => p.text).join(' ');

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
  assert.ok(draftProblems(more).some(p => p.text.includes('Where was it played?')), 'it still needs its fact and options');
  assert.equal(addQuestion(emptyDraft('save'), 'goalkeeper').questions[0].prompt, 'Who is the goalkeeper?');
});

test('the easiest questions start required, and the designer can change that', () => {
  const required = d => d.questions.filter(q => !q.optional).map(q => q.kind);
  const d = generateQuestions(filled());
  assert.deepEqual(required(d), ['scorer', 'teams', 'year', 'winner']);
  // By hand, a question starts as its template says.
  let hand = emptyDraft('goal', 'by-hand');
  for (const kind of ['year', 'competition', 'winner', 'venue']) hand = addQuestion(hand, kind);
  assert.deepEqual(required(hand), ['year', 'winner']);
  // With only bonus questions, the easiest new one is required.
  const bonus = emptyDraft('goal', 'bonus');
  for (const f of bonus.facts) if (['assister', 'final-score', 'competition'].includes(f.kind)) f.value = 'x';
  assert.deepEqual(required(generateQuestions(bonus)), ['competition']);
  assert.deepEqual(required(addQuestion(emptyDraft('goal'), 'venue')), ['venue']);
  // What the designer chose stays, also when building again.
  for (const q of d.questions) q.optional = true;
  assert.deepEqual(required(generateQuestions(d)), []);
  assert.deepEqual(required(addQuestion(d, 'venue')), ['venue']);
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
  assert.match(told(d), /"Who scored\?" needs 3 more wrong options\. Type them under Answers/);
});

test('problems name what to fix', () => {
  const d = emptyDraft('save');
  assert.match(told(d), /The clip has no id\. .*type one with lowercase letters/);
  assert.match(told(d), /reveal line.*Type it under "Clip details and facts"/);
  assert.match(told(d), /no questions yet.*press "New question"/);
  // Each one leads to its field: the easiest question to require, the first empty or repeated option.
  const optional = generateQuestions(filled());
  optional.questions.forEach((q, i) => { q.optional = true; q.difficulty = i === 1 ? 1 : 3; });
  const all = draftProblems(optional).find(p => p.at === 'optional');
  assert.equal(all.question, 1);
  assert.match(all.text, /untick "Optional", next to Difficulty/);
  const gaps = generateQuestions(filled());
  gaps.questions[0].prompt = ' ';
  gaps.questions[0].wrong = ['A', '', 'B'].map(label => ({label, source: 'designer'}));
  assert.deepEqual(draftProblems(gaps).filter(p => p.question === 0).map(p => [p.at, p.option]), [['prompt', undefined], ['wrong', 1]]);
  assert.match(told(gaps), /Question 1 \(Scorer\) needs 1 more wrong option\. Type it/);
  const unverified = filled();
  unverified.facts[0].verified = false;
  // Confirming is optional: the pack says which facts nobody confirmed.
  assert.deepEqual(draftProblems(unverified), draftProblems(filled()));
  assert.deepEqual(toEpisode(unverified).facts.filter(f => !f.verified).map(f => f.kind), ['scorer']);
  assert.equal(fromEpisode(toEpisode(unverified)).facts.find(f => f.kind === 'scorer').verified, false);
  const dup = generateQuestions(filled());
  dup.questions[0].wrong = ['Dennis Bergkamp', 'A', 'B'].map(label => ({label, source: 'designer'}));
  assert.match(told(dup), /has the answer "Dennis Bergkamp" twice\. Change or clear one/);
  assert.equal(draftProblems(dup)[0].option, 0);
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

test('a removed question stays out when building from facts, until it is added again', () => {
  const d = generateQuestions(filled()), winner = d.questions[3];
  const less = removeQuestion(d, 'winner');
  assert.deepEqual(less.questions.map(q => q.kind), ['scorer', 'teams', 'year', 'competition']);
  assert.deepEqual(generateQuestions(less).questions.map(q => q.kind), ['scorer', 'teams', 'year', 'competition']);
  assert.deepEqual(skippedKinds(less), ['winner']);
  assert.ok(newQuestionKinds(less).includes('winner'));
  // Undo puts the same question back in its place, but never twice.
  const undone = restoreQuestion(less, winner, 3);
  assert.deepEqual(undone.questions, d.questions);
  assert.equal(restoreQuestion(undone, winner, 0), undone);
  // Adding it by hand ends the removal.
  const added = addQuestion(less, 'winner');
  assert.deepEqual([added.questions.at(-1).kind, added.removed, skippedKinds(added)], ['winner', [], []]);
  // A saved clip still knows: its template fact has no question.
  const back = fromEpisode(toEpisode(less));
  assert.deepEqual(generateQuestions(back).questions.map(q => q.kind), ['scorer', 'teams', 'year', 'competition']);
});

test('problems of a question go with it, and its fact is saved as it is', () => {
  const d = generateQuestions(filled());
  d.facts.find(f => f.kind === 'competition').verified = false;
  const about = x => draftProblems(x).filter(p => /competition/i.test(p.text));
  assert.equal(about(d).length, 1);
  const less = removeQuestion(d, 'competition');
  assert.deepEqual(about(less), []);
  assert.deepEqual(toEpisode(less).facts.find(f => f.kind === 'competition'), {id: 'competition', kind: 'competition', value: 'FIFA World Cup', source: 'https://example.org', verified: false});
});

test('option ids stay unique when labels slug alike', () => {
  const d = generateQuestions(filled());
  d.questions = [d.questions[0]];
  d.questions[0].wrong = ['Dennis-Bergkamp!', 'dennis bergkamp jr', 'X'].map(label => ({label, source: 'designer'}));
  const ids = toEpisode(d).questions[0].options.map(o => o.id);
  assert.equal(new Set(ids).size, 4);
});

const ai = (kind, value, confidence = 'high') => ({kind, value, confidence, evidence: `saw ${value}`});
const values = d => Object.fromEntries(d.facts.filter(f => f.value).map(f => [f.kind, f.value]));

test('AI facts fill an empty form unverified, and home and away become the teams', () => {
  const d = emptyDraft('goal', 'x');
  const out = applyAiFacts(d, {eventType: 'save', facts: [ai('competition', 'UEFA Champions League'), ai('home-team', 'Paris Saint-Germain'), ai('away-team', 'Benfica', 'medium'), ai('goalkeeper', 'Gianluigi Donnarumma', 'low'), ai('year', 'about 2022')]}, {fresh: true, eventChosen: false});
  assert.equal(out.eventType, 'save');
  assert.deepEqual(out.facts.slice(0, 5).map(f => f.kind), TEMPLATES.save.map(t => t.kind));
  assert.deepEqual(values(out), {goalkeeper: 'Gianluigi Donnarumma', teams: 'Paris Saint-Germain v Benfica', competition: 'UEFA Champions League'});
  assert.ok(out.facts.every(f => !f.verified));
  assert.equal(out.facts.find(f => f.kind === 'teams').ai.confidence, 'medium');
  assert.ok(isUntouched(d) && !isUntouched(out), 'the given draft is not changed');
  // The note about the AI stays in the editor.
  assert.ok(toEpisode(out).facts.every(f => !('ai' in f)));
});

test('AI facts never replace typed or verified facts, the chosen event, or add rows to a started form', () => {
  const d = emptyDraft('goal', 'x');
  d.facts.find(f => f.kind === 'scorer').value = 'Dennis Bergkamp';
  const first = applyAiFacts(d, {eventType: 'save', facts: [ai('scorer', 'Marc Overmars'), ai('year', '1997'), ai('winner', 'Netherlands'), ai('venue', 'Marseille')]}, {fresh: false});
  assert.equal(first.eventType, 'goal');
  assert.deepEqual(values(first), {scorer: 'Dennis Bergkamp', year: '1997', winner: 'Netherlands'});
  first.facts.find(f => f.kind === 'winner').verified = true;
  // Asking again corrects only what the AI filled in and nobody checked.
  assert.deepEqual(values(applyAiFacts(first, {facts: [ai('year', '1998'), ai('winner', 'Argentina')]})), {scorer: 'Dennis Bergkamp', year: '1998', winner: 'Netherlands'});
  assert.equal(applyAiFacts(emptyDraft('goal'), {eventType: 'save', facts: []}, {fresh: true, eventChosen: true}).eventType, 'goal');
  assert.deepEqual(values(applyAiFacts(emptyDraft('save'), {facts: [ai('year', '1998'), ai('goalkeeper', 'Edwin van der Sar')]}, {only: ['goalkeeper']})), {goalkeeper: 'Edwin van der Sar'});
});

test('a clip is online when its last save is the one that was uploaded', () => {
  const episodes = {a: {savedAt: '2026-12-26T10:00:00Z'}, b: {savedAt: '2026-12-26T12:00:00Z'}, c: {}};
  assert.equal(isOnline(undefined, 'a'), false);
  assert.equal(isOnline({episodes}, 'a'), false);
  // The computer's clock may run ahead of the server's, so the saves are compared, not the times.
  const published = {at: '2026-12-26T09:00:00Z', episodes: {a: 1, b: 2, c: 1}, saved: {a: '2026-12-26T10:00:00Z', b: '2026-12-26T11:00:00Z'}};
  assert.deepEqual(['a', 'b', 'c'].map(id => isOnline({episodes, published}, id)), [true, false, false]);
  assert.deepEqual(waitingClips({episodes, published}, ['a']), ['b']);
  assert.deepEqual(waitingClips({episodes, published}, ['b']), []);
  // Uploads recorded before 0.25 only have their time.
  const older = {at: '2026-12-26T11:00:00Z', episodes: {a: 1, b: 1}};
  assert.deepEqual(['a', 'b'].map(id => isOnline({episodes, published: older}, id)), [true, false]);
  assert.deepEqual(waitingClips({episodes}, ['a']), ['b']);
});

test('the reveal line follows the facts until the designer writes one', () => {
  const d = filled();
  Object.assign(d, {reveal: '', revealAuto: undefined});
  assert.equal(syncReveal(d), true);
  assert.equal(d.reveal, 'Dennis Bergkamp. Netherlands v Argentina, won by Netherlands. FIFA World Cup, 1998.');
  assert.equal(syncReveal(d), false);
  d.facts.push({kind: 'minute', value: "90'", source: '', verified: true});
  Object.assign(d.facts.find(f => f.kind === 'final-score'), {value: '2-1', verified: true});
  syncReveal(d);
  assert.equal(d.reveal, "Dennis Bergkamp, 90'. Netherlands v Argentina, 2-1, won by Netherlands. FIFA World Cup, 1998.");
  // Written, or emptied on purpose, it stays.
  for (const reveal of ['Bergkamp!', '']) {
    Object.assign(d, {reveal, revealAuto: false});
    assert.equal(syncReveal(d), false);
    assert.equal(d.reveal, reveal);
  }
  // Text from a saved clip or an older draft is the designer's.
  Object.assign(d, {reveal: 'Older text.', revealAuto: undefined});
  assert.equal(syncReveal(d), false);
  assert.ok(!('revealAuto' in toEpisode(d)));
});

test('the reveal line fits each event', () => {
  const line = (type, facts) => revealFromFacts({...emptyDraft(type), facts: Object.entries(facts).map(([kind, value]) => ({kind, value, source: '', verified: false}))});
  assert.equal(line('save', {goalkeeper: 'Gordon Banks', shooter: 'Pelé', year: '1970', competition: '1970 FIFA World Cup'}), 'Save by Gordon Banks from Pelé. 1970 FIFA World Cup.');
  assert.equal(line('penalty', {shooter: 'Antonín Panenka', goalkeeper: 'Sepp Maier'}), 'Penalty by Antonín Panenka against Sepp Maier.');
  assert.equal(line('card', {player: 'Zinedine Zidane', year: '2006'}), 'Zinedine Zidane sent off. 2006.');
  assert.equal(line('goal', {}), '');
});

test('the AI intro fills an empty field, unless it names a fact', () => {
  const facts = [ai('home-team', 'Netherlands'), ai('scorer', 'Dennis Bergkamp')], blank = emptyDraft('goal');
  const d = applyAiIntro(blank, {intro: 'A long ball and one perfect touch.', facts});
  assert.deepEqual([d.intro, d.introAi], ['A long ball and one perfect touch.', true]);
  assert.equal(applyAiIntro(d, {intro: 'Watch the first touch.', facts}).intro, 'Watch the first touch.');
  assert.equal(applyAiIntro({...d, introAi: false}, {intro: 'Watch the first touch.', facts}).intro, d.intro);
  for (const intro of ['Bergkamp at his best.', 'The Netherlands need a goal.']) assert.equal(applyAiIntro(blank, {intro, facts}).intro, '');
  // Also when it names what the designer typed.
  assert.equal(applyAiIntro(filled(), {intro: 'Late drama in 1998.', facts: []}).intro, '');
  assert.ok(!('introAi' in toEpisode({...filled(), introAi: true})));
});

test('facts say what they lack', () => {
  let d = filled();
  assert.equal(factNeed(d, 'scorer'), null);
  d.facts.find(f => f.kind === 'scorer').verified = false;
  assert.equal(factNeed(d, 'scorer'), 'confirm');
  assert.equal(factNeed(d, 'assister'), null, 'an empty fact nobody asks about');
  d = addQuestion(d, 'assister');
  assert.equal(factNeed(d, 'assister'), 'value');
});
