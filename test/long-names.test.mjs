// Programs make keys out of whole texts, such as a cache that uses the JSON of its arguments.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasNear, nearest } from '../dist/answer/format.js';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const TEXT = 'a customer note that is not short at all, '.repeat(24);

/** How many characters `run` looks at. */
function charactersOf(run) {
  const { charCodeAt } = String.prototype;
  let count = 0;
  String.prototype.charCodeAt = function (at) {
    count++;
    return charCodeAt.call(this, at);
  };
  try {
    run();
  } finally {
    String.prototype.charCodeAt = charCodeAt;
  }
  return count;
}

test('comparing long names takes no more than looking at them a few times', () => {
  const reversed = [...TEXT].reverse().join('');
  const names = Array.from({ length: 50 }, (_, i) => `{"id":${i},"note":"${TEXT}${i}"}`);
  names.push(reversed, TEXT.replaceAll('a', 'e'), TEXT.replaceAll(' ', '-') + 'x');
  const all = names.reduce((n, name) => n + name.length, 0);
  for (const wanted of [`{"note":"${TEXT}30","id":30}`, TEXT, reversed.slice(1)])
    for (const search of [nearest, hasNear]) {
      const count = charactersOf(() => search(wanted, names));
      assert.ok(count > 0 && count <= 8 * all, `${count} characters for names with ${all}`);
    }
});

test('a long name is similar when only a short piece differs', () => {
  const name = `{"note":"${TEXT}","id":7}`;
  assert.equal(nearest(name.replace('7', '8'), ['other', name]), name);
  assert.equal(nearest(name.toUpperCase().replaceAll(' ', '_'), ['other', name]), name);
  assert.equal(nearest(`{"id":7,"note":"${TEXT}"}`, ['other', name]), null);
});

/** All notes of an answer about a variable. */
function notesOf(t, source, line, name) {
  const folder = temporaryFolder(t, { 'main.js': source });
  howcome(folder, '--quiet', 'node', 'main.js');
  const { status, stdout, stderr } = howcome(folder, 'why', `main.js:${line}`, name, '--json');
  assert.equal(status, 0, stderr);
  const { summary, steps } = JSON.parse(stdout);
  return [summary, ...steps.flatMap(({ notes }) => notes)];
}

const SETUP = `const text = ${JSON.stringify(TEXT)};
const key = JSON.stringify({ text, id: 7 }), o = { [key]: 1 }, map = new Map([[key, 2]]);
`;
/** Two cut keys and the words around them. */
const MOST = 200;

for (const [what, code, told] of [
  ['a similar key', "o[key.replace('7', '8')]", /has no "….*"id":8}", but it has "….*"id":7}"/],
  ['a key that nothing is similar to', "o['x' + text]", /has no "xa customer note .*…", it has "/],
  ['a deleted key', '(delete o[key], o[key])', /"{"text":"a customer .*…" was deleted/],
  ['a Map that is used like an object', 'map[key]', /the entry "{"text":"a customer .*…" is read with/],
  ['a variable of the environment', 'process.env[key]', /process\.env has no "{"text":"a customer .*…"/],
  ['an object with such a key', '(o[key] = 3, o)', /becomes 3/],
  ['parsed JSON', 'JSON.parse(`{"${text}":1}`)', /gave { "a customer .*…: 1 }/],
  ['a symbol', 'Symbol(text)', /Symbol\(a customer .*…\)/],
])
  test(`notes cut long names: ${what}`, (t) => {
    const notes = notesOf(t, `${SETUP}const found = ${code};\nconsole.log(found);`, 4, 'found');
    assert.match(notes.join('\n'), told);
    for (const note of notes) assert.ok(note.length <= MOST, note);
  });
