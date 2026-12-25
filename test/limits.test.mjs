// The recorder has limits of its own. Reaching one must not disturb the program or lead to a wrong claim.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Log } from '../dist/runtime/log.js';
import { EventKind } from '../dist/trace/kinds.js';

const write = (log, value) => log.write(EventKind.Assign, 1, 0, 0, 0, 0, value);

test('more texts than can be stored', () => {
  const log = new Log(null, 2, 4);
  const values = Array.from({ length: 20 }, (_, i) => `text ${i}`);
  const events = values.map((value) => write(log, value));
  assert.equal(log.strings.length, 4);
  events.forEach((id, i) => assert.ok(log.holds(id, values[i])));
  assert.equal(log.holds(events[0], 'another text'), false);
});

// A text of this size is copied as soon as one character of it is read. In 20,000 rounds that would be more than a
// trillion characters, so these tests only finish when the recorder leaves the text alone.
const HUGE = 2 ** 26;
const ROUNDS = 20_000;

function grow(log, step) {
  let text = 'x'.repeat(HUGE);
  let before = write(log, text);
  for (let i = 0; i < ROUNDS; i++) {
    const next = step(text);
    log.joined(next.text, next.first, before);
    text = next.text;
    before = write(log, text);
    assert.ok(log.holds(before, text));
  }
  return text;
}
const append = (text) => ({ text: text + 'y', first: '' });
const prepend = (text) => ({ text: 'y' + text, first: 'y' });

test('a long text that grows is not read again', () => {
  for (const step of [append, prepend]) assert.equal(grow(new Log(null, 2), step).length, HUGE + ROUNDS);
});

test('a long text that grows after the limit of texts was reached is not read at all', () => {
  const log = new Log(null, 2, 4);
  for (const step of [append, prepend]) assert.equal(grow(log, step).length, HUGE + ROUNDS);
  assert.equal(log.strings.length, 4);
});

test('a long text that grows after the characters were used up is not read again', () => {
  for (const step of [append, prepend]) {
    const log = new Log(null, 2, undefined, 0);
    assert.equal(grow(log, step).length, HUGE + ROUNDS);
    assert.ok(log.strings.every((stored) => typeof stored !== 'string' || stored.length <= 20));
  }
});

test('texts are shortened, but not mistaken for others, after the characters were used up', () => {
  const log = new Log(null, 2, undefined, 0);
  const text = 'a text that is longer than twenty characters';
  const id = write(log, text);
  assert.ok(log.holds(id, text));
  assert.equal(log.holds(id, `${text}!`), false);
});
