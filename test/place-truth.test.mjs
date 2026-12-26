import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkPlaces, programsOf } from '../bench/truth/places.mjs';
import { temporaryFolder } from './helpers/record.mjs';

test('expressions of generated programs have the values that a run without howcome gave them', (t) => {
  // Together these have getters, setters, a proxy, waiting loops, and every kind of expression that can fail.
  const seeds = [10, 27, 50, 103, 663, 1020, 1043, 1135];
  const { places, lists, wrong } = checkPlaces(join(temporaryFolder(t), 'all'), seeds.flatMap(programsOf));
  assert.deepEqual(wrong, []);
  assert.ok(places > 7000, `${places} places`);
  assert.ok(lists > 6000, `${lists} lists`);
});

test('so have those of programs with parts of the language that generated programs do not use', (t) => {
  const folder = new URL('values/', import.meta.url);
  const programs = readdirSync(folder).map((name) => ({
    seed: name,
    name,
    source: readFileSync(new URL(name, folder), 'utf8'),
  }));
  const { places, wrong } = checkPlaces(join(temporaryFolder(t), 'all'), programs);
  assert.deepEqual(wrong, []);
  assert.ok(places > 600, `${places} places`);
});
