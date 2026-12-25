import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, investigate, temporaryFolder } from './helpers/record.mjs';

// None of these arrays fits into memory with one entry for each position.

const LENGTH = 400_000_000;

/** Records a program and gives the answers about variables in some of its lines. */
function answers(t, source, ...questions) {
  const folder = temporaryFolder(t, { 'main.js': source });
  const run = howcome(folder, '--quiet', 'node', 'main.js');
  assert.equal(run.status, 0, run.stderr);
  return questions.map(([line, name]) => {
    const { status, stdout, stderr } = howcome(folder, 'why', `main.js:${line}`, name);
    assert.equal(status, 0, stderr);
    return stdout.replace(/\s+/g, ' ');
  });
}

test('an element far behind the end of an array', (t) => {
  const [all, last, tail] = answers(
    t,
    `const list = [1];
list[${LENGTH}] = 4;
const same = list;
const last = same.at(-1);
const tail = list.slice(-3).concat(list.slice(0, 1));`,
    [3, 'same'],
    [4, 'last'],
    [5, 'tail'],
  );
  assert.match(all, /same is \[1, empty, .*… \d+ more\]/);
  assert.match(all, /list\[400000000\] \(key "400000000"\) becomes 4/);
  assert.match(last, /last is 4/);
  assert.match(last, /list\[400000000\] \(key "400000000"\) becomes 4/);
  assert.match(tail, /tail is \[empty, empty, 4, 1\]/);
});

test('an array that was made longer by its length', (t) => {
  const [all, other, short] = answers(
    t,
    `const list = [1, 2];
list.length = ${LENGTH};
const same = list;
const other = new Array(${LENGTH});
other[7] = 'x';
const seen = other;
list.length = 3;
const short = list;`,
    [3, 'same'],
    [6, 'seen'],
    [8, 'short'],
  );
  assert.match(all, /same is \[1, 2, empty, .*… \d+ more\]/);
  assert.match(all, /list\.length becomes 400000000/);
  assert.match(other, /seen is \[empty, empty, empty, empty, empty, empty, empty, "x", empty/);
  assert.match(short, /short is \[1, 2, empty\]/);
});

test('a change in the middle of an array that mostly consists of holes', (t) => {
  // The engine itself visits every position of a longer one.
  const [gone, middle, moved] = answers(
    t,
    `const list = ['a'];
list[1000] = 'b';
list[3000000] = 'c';
const gone = list.splice(1000, 2, 'new', 'newer', 'newest');
const middle = list.slice(998, 1004);
const moved = list[3000001];`,
    [4, 'gone'],
    [5, 'middle'],
    [6, 'moved'],
  );
  assert.match(gone, /gone is \["b", empty\]/);
  assert.match(middle, /middle is \[empty, empty, "new", "newer", "newest", empty\]/);
  assert.match(moved, /moved is "c"/);
  assert.match(moved, /list\[3000000\] \(key "3000000"\) becomes "c"/);
});

test('questions about different moments of such an array in any order', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const list = [];
list[${LENGTH}] = 1;
list[5] = 2;
list.push(3);
delete list[5];
list.length = 10;
list[4294967294] = 4;`,
  });
  const { investigation, status, stderr } = investigate(folder, 'node', 'main.js');
  assert.equal(status, 0, stderr);
  const { graph, trace } = investigation;
  const list = graph.objectId(trace.first);
  const at = (moment) => {
    const { elements } = graph.objects.stateAt(list, moment);
    return [elements.length, ...Array.from(elements.known(), ({ value }) => value.payload)];
  };
  const changes = graph.objects.changesOf(list);
  const expected = [
    [0],
    [LENGTH + 1, 1],
    [LENGTH + 1, 2, 1],
    [LENGTH + 2, 2, 1, 3],
    [LENGTH + 2, 1, 3],
    [10],
    [4294967295, 4],
  ];
  assert.equal(changes.length, expected.length);
  for (const i of [6, 0, 3, 1, 5, 2, 4, 6, 5, 4, 3, 2, 1, 0])
    assert.deepEqual(at(changes[i]), expected[i], `change ${i}`);
});
