// Real packages with their own tests, at fixed versions. They are kept outside the repository in bench/.cache.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('..', import.meta.url));
export const cache = join(project, 'bench', '.cache');
export const folder = join(cache, 'libraries');
export const howcome = join(project, 'dist', 'cli', 'main.js');
const mocha = join(folder, 'node_modules', 'mocha', 'bin', '_mocha');

// The tests of these packages need them; one shared installation keeps the downloads small.
const TOOLS = [
  ...['mocha@10.8.2', 'chai@3.5.0', 'fast-check@2.25.0', 'fill-range@7.1.1', 'argparse@2.0.1'],
  ...['bash-path@2.0.1', 'lru-cache@4.1.5', 'jake@10.9.2', 'safe-buffer@5.2.1'],
  ...['supertest@7.0.0', 'after@0.8.2', 'cookie-parser@1.4.6'],
];

/** `sources`: where faults are injected. `install`: the package has dependencies of its own. */
export const libraries = [
  { name: 'braces', repository: 'micromatch/braces', tag: '3.0.3', sources: ['lib', 'index.js'] },
  { name: 'cookie', repository: 'jshttp/cookie', tag: 'v0.7.2', sources: ['index.js'] },
  {
    name: 'ejs',
    repository: 'mde/ejs',
    tag: 'v3.1.10',
    sources: ['lib'],
    options: ['-u', 'tdd'],
    // The tests of the command line tool start other processes, and values are not followed between processes.
    faultTests: ['test/ejs.js', 'test/utils.js'],
  },
  {
    name: 'express',
    repository: 'expressjs/express',
    tag: '4.21.1',
    sources: ['lib'],
    options: ['--require', 'test/support/env'],
    // Its tests see everything through HTTP, and values are not followed through a socket.
    faults: false,
    install: true,
  },
  {
    name: 'fraction',
    repository: 'rawify/Fraction.js',
    tag: 'v5.2.1',
    sources: ['dist/fraction.js'],
    tests: ['tests/fraction.test.js'],
  },
  { name: 'js-yaml', repository: 'nodeca/js-yaml', tag: '4.1.0', sources: ['lib'] },
  { name: 'picomatch', repository: 'micromatch/picomatch', tag: '4.0.2', sources: ['lib'] },
  {
    name: 'punycode',
    repository: 'mathiasbynens/punycode.js',
    tag: 'v2.3.1',
    sources: ['punycode.js'],
    tests: ['tests'],
  },
  {
    name: 'koa',
    repository: 'koajs/koa',
    tag: 'v3.0.0',
    sources: ['lib'],
    install: true,
    runner: 'node:test',
    faults: false,
  },
];

const loopback = fileURLToPath(new URL('loopback.cjs', import.meta.url));

/** Arguments for Node that run the tests of a package. */
export function testCommand(library, { bail = false, tests = library.tests ?? [], title } = {}) {
  if (library.runner === 'node:test')
    return ['--require', loopback, '--test', '--test-concurrency=2', '--test-reporter=tap', ...tests];
  const more = [...(bail ? ['--bail'] : []), ...(title ? ['--fgrep', title] : [])];
  return [
    '--require',
    loopback,
    mocha,
    '--reporter',
    'json',
    '--timeout',
    '20000',
    ...(library.options ?? []),
    ...more,
    ...tests,
  ];
}

const npmInstall = (cwd, ...packages) =>
  execFileSync(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--omit=dev',
      '--no-package-lock',
      '--no-audit',
      '--no-fund',
      ...packages,
    ],
    { cwd, stdio: 'inherit' },
  );

/** Downloads what is missing for some packages. Install scripts never run. */
export function prepare(wanted = libraries) {
  mkdirSync(folder, { recursive: true });
  if (!existsSync(mocha)) {
    writeFileSync(join(folder, 'package.json'), '{"private":true}');
    npmInstall(folder, ...TOOLS);
  }
  for (const { name, repository, tag, install } of wanted) {
    const target = join(folder, name);
    if (existsSync(target)) continue;
    const url = `https://github.com/${repository}.git`;
    const options = ['-c', 'advice.detachedHead=false', 'clone', '-q', '--depth', '1', '--branch', tag];
    execFileSync('git', [...options, url, target], { stdio: 'inherit' });
    if (install) npmInstall(target);
  }
}
