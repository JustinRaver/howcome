// A borrowed `apply` whose list contains itself comes back to the same call every time. The engine itself does not end
// then (Node 24 and 26 on arm64), so only the part of the recorder can be tested, in a process that can be stopped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const recorder = new URL('../dist/runtime/recorder.js', import.meta.url).href;

test('looking for the function behind borrowed calls ends for a list that contains itself', () => {
  const code = `import { Recorder } from ${JSON.stringify(recorder)};
const { apply } = Function.prototype;
const list = [apply];
list[1] = list;
const own = new Recorder(2);
console.log(own.lostCall(apply, apply, list), own.lostCall(apply, apply, [apply, [5, []]]));`;
  const { stdout, signal } = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(signal, null);
  assert.equal(stdout, 'null { value: 5 }\n');
});
