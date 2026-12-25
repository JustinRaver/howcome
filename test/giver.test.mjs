// Which call is named for a change that nobody recorded, when unrecorded code already had an object around it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const files = {
  'node_modules/box/index.js': `exports.first = (app) => { app.config.x = 2; };
exports.second = () => {};`,
  'object.js': `const box = require('box');
const app = {};
box.second(app);
const config = { x: 1 };
app.config = config;
box.first(app);
const got = config.x;`,
  'function.js': `const box = require('box');
function app() {}
app.config = { x: 1 };
box.first(app);
box.second(app);
const got = app.config.x;`,
};

test('the call that had the object last is named', (t) => {
  const folder = temporaryFolder(t, files);
  howcome(folder, '--quiet', 'node', 'object.js');
  const { stdout } = howcome(folder, 'why', 'object.js:7', 'got');
  assert.match(
    stdout,
    /changed by code that is not recorded; such\s+code\s+can\s+reach\s+the\s+object\s+through\s+box\.first\(app\)/,
  );
});

test('a change inside of a function object is blamed on the call before it was noticed', (t) => {
  const folder = temporaryFolder(t, files);
  howcome(folder, '--quiet', 'node', 'function.js');
  const { stdout } = howcome(folder, 'why', 'function.js:6', 'got');
  assert.match(
    stdout,
    /changed by code that is not recorded; such\s+code\s+can\s+reach\s+the\s+object\s+through\s+box\.first\(app\)/,
  );
});
