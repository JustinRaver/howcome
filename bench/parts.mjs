// What all measurements have in common: they can run in parts, on several computers, and write what they found to a
// file. All parts together do exactly what one run without `--part` does. `summary.mjs` puts them together.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** Reads the arguments of a measurement. `--part 3/10` and `--json FILE` work with all of them. */
export function measurement(script, options = {}) {
  const { values, positionals } = parseArgs({
    options: { part: { type: 'string', default: '1/1' }, json: { type: 'string' }, ...options },
    allowPositionals: true,
  });
  const [, index, of] = /^(\d+)\/(\d+)$/.exec(values.part)?.map(Number) ?? [];
  if (!(index >= 1 && index <= of)) {
    console.error(`--part needs a number of all parts, such as 3/10, and not ${values.part}`);
    process.exit(2);
  }
  return {
    values,
    positionals,
    /** The units of work that belong to this part. */
    share: (units) => units.filter((_, i) => i % of === index - 1),
    /** Writes the result. `config` names what was measured: only parts with the same one belong together. */
    save(config, data) {
      if (!values.json) return;
      const [{ model }] = cpus();
      const system = `${process.platform} ${process.arch}, ${cpus().length} × ${model.trim()}`;
      const about = { script, config, part: index, of, node: process.version, system };
      mkdirSync(dirname(resolve(values.json)), { recursive: true });
      writeFileSync(values.json, `${JSON.stringify({ ...about, data }, null, 1)}\n`);
    },
  };
}

/** Seeds in batches that run in one process each. */
export function batches(first, count, size) {
  return Array.from({ length: Math.ceil(count / size) }, (_, i) =>
    Array.from({ length: Math.min(size, count - i * size) }, (_, j) => first + i * size + j),
  );
}

/** Adds up the numbers in the values of an object. */
export function addCounts(total, more) {
  for (const [name, n] of Object.entries(more)) total[name] = (total[name] ?? 0) + n;
  return total;
}

/**
 * Runs a command and measures the CPU time of it and of the processes that it started. This is a part of bash, which
 * macOS and Linux have, while `/usr/bin/time` is not on every Linux and has other options there.
 */
export function timed(command, options) {
  const result = spawnSync('bash', ['-c', 'TIMEFORMAT=\'cpu %3U %3S\'; time "$@"', 'bash', ...command], {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    ...options,
    env: { ...(options.env ?? process.env), LC_ALL: 'C' },
  });
  const [, user, system] = /cpu ([\d.]+) ([\d.]+)\s*$/.exec(result.stderr) ?? [];
  if (user === undefined) throw new Error(`${command.join(' ')} was stopped:\n${result.stderr}`);
  return { ...result, seconds: Number(user) + Number(system) };
}
