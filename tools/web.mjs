/** Writes dist/howcome-web.mjs: `src/web.ts` in one file for module workers, without anything of Node. */
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const standIn = (name) => `./src/web/${name}.ts`;

await build({
  absWorkingDir: root,
  entryPoints: ['src/web.ts'],
  outfile: 'dist/howcome-web.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2024',
  minify: true,
  legalComments: 'inline',
  logLevel: 'warning',
  alias: { 'node:util': standIn('util'), 'node:path': standIn('path'), 'node:module': standIn('module') },
  inject: [standIn('process')],
});
