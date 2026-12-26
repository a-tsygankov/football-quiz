import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {Ajv2020} from 'ajv/dist/2020.js';
import {validatePack, episodeEra, episodeCompetition} from '../app/pack.js';

const root = new URL('../', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const schema = read('schema/pack-v1.schema.json');
const checkSchema = new Ajv2020({allErrors: true}).compile(schema);
const sample = read('packs/sample-classics/pack.json');
const clone = value => structuredClone(value);

test('every bundled pack passes the schema, the validator, and has its media', () => {
  for (const dir of readdirSync(new URL('packs/', root))) {
    const pack = read(`packs/${dir}/pack.json`);
    assert.equal(pack.id, dir, 'pack id must match its folder');
    assert.ok(checkSchema(pack), JSON.stringify(checkSchema.errors));
    assert.deepEqual(validatePack(pack), []);
    for (const ep of pack.episodes) {
      for (const file of Object.values(ep.media)) assert.ok(existsSync(new URL(`packs/${dir}/${file}`, root)), file);
    }
  }
});

const broken = {
  'two correct options': p => { p.episodes[0].questions[0].options[1].correct = true; },
  'three options': p => { p.episodes[0].questions[0].options.pop(); },
  'a fact that does not say whether it was confirmed': p => { delete p.episodes[0].facts[0].verified; },
  'difficulty 6': p => { p.episodes[0].questions[0].difficulty = 6; },
  'media outside the pack': p => { p.episodes[0].media.original = '../secret.mp4'; },
  'unknown event type': p => { p.episodes[0].eventType = 'corner'; },
  'wrong format version': p => { p.formatVersion = 2; },
};

for (const [name, change] of Object.entries(broken)) {
  test(`the validator and the schema both reject ${name}`, () => {
    const pack = clone(sample);
    change(pack);
    assert.notDeepEqual(validatePack(pack), []);
    assert.equal(checkSchema(pack), false);
  });
}

test('a pack with unconfirmed facts is valid', () => {
  const pack = clone(sample);
  pack.episodes[0].facts[0].verified = false;
  assert.deepEqual(validatePack(pack), []);
  assert.ok(checkSchema(pack), JSON.stringify(checkSchema.errors));
});

test('the validator catches what the schema cannot', () => {
  const dupLabel = clone(sample);
  dupLabel.episodes[0].questions[0].options[1].label = 'dennis bergkamp';
  assert.match(validatePack(dupLabel).join(), /duplicates another option/);
  const badRef = clone(sample);
  badRef.episodes[0].questions[0].factId = 'missing';
  assert.match(validatePack(badRef).join(), /does not match a fact/);
  const allOptional = clone(sample);
  allOptional.episodes[0].questions.forEach(q => { q.optional = true; });
  assert.match(validatePack(allOptional).join(), /not optional/);
  const badGlimpse = clone(sample);
  badGlimpse.episodes[0].media.glimpse = '../outside.mp4';
  assert.match(validatePack(badGlimpse).join(), /media\.glimpse/);
});

test('the competition hint names competition and stage, unless a question asks for them', () => {
  assert.equal(episodeCompetition(sample.episodes[0]), 'FIFA World Cup, Quarter-final');
  assert.equal(episodeCompetition(sample.episodes[1]), undefined); // asks "Which competition?"
  assert.equal(episodeCompetition(sample.episodes[2]), undefined); // no competition fact
});

test('era comes from the year fact', () => {
  assert.equal(episodeEra(sample.episodes[0]), '1990s');
  assert.equal(episodeEra({...sample.episodes[0], facts: []}), undefined);
});
