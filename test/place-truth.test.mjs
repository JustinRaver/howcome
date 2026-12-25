import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkPlaces } from '../bench/truth/places.mjs';
import { temporaryFolder } from './helpers/record.mjs';

test('expressions of generated programs have the values that a run without howcome gave them', (t) => {
  // These have setters, proxies, objects that are being made, and loops that wait.
  const { places, lists, wrong } = checkPlaces(join(temporaryFolder(t), 'all'), [6, 8, 27, 32, 97, 1219]);
  assert.deepEqual(wrong, []);
  assert.ok(places > 1500, `${places} places`);
  assert.ok(lists > 1200, `${lists} lists`);
});
