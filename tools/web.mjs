/** Writes dist/howcome-web.mjs: `src/web.ts` in one file for module workers, without anything of Node. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const standIn = (name) => `./src/web/${name}.ts`;
const licences = `howcome ${JSON.parse(read('package.json')).version}, https://github.com/JustinRaver/howcome
Copyright (c) 2026 Justin Raver
It contains acorn, https://github.com/acornjs/acorn
Copyright (C) 2012-2022 by various contributors (see AUTHORS)
It writes values as Node.js does, https://github.com/nodejs/node/blob/main/lib/internal/util/inspect.js
Copyright Node.js contributors
All three have the same licence:\n\n${read('LICENSE').replace(/^Copyright.*\n\n/m, '')}`;

await build({
  absWorkingDir: root,
  entryPoints: ['src/web.ts'],
  outfile: 'dist/howcome-web.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2024',
  minify: true,
  banner: { js: `/*\n${licences}*/` },
  legalComments: 'inline',
  logLevel: 'warning',
  alias: { 'node:util': standIn('util'), 'node:path': standIn('path'), 'node:module': standIn('module') },
  inject: [standIn('process')],
});
