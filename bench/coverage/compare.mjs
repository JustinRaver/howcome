// Compares what howcome says about lines ("did run", "did not run", "was never called") with what V8 counted.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Run } from '../../dist/answer/run.js';
import { lastRun, readRecording } from '../../dist/trace/folder.js';

const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));

/** For every process: how often V8 ran the code at a position of a file. */
function v8Counts(folder) {
  const processes = readdirSync(folder)
    .filter((name) => name.startsWith('coverage-'))
    .map((name) => {
      const { result } = JSON.parse(readFileSync(join(folder, name), 'utf8'));
      return Map.groupBy(result, ({ url }) => url);
    });
  const countIn = (script, offset) => {
    let smallest = null;
    for (const { ranges } of script.functions)
      for (const range of ranges) {
        if (offset < range.startOffset || offset >= range.endOffset) continue;
        const size = range.endOffset - range.startOffset;
        // Inner ranges come after the ones around them.
        if (!smallest || size <= smallest.size) smallest = { size, count: range.count };
      }
    return smallest?.count ?? 0;
  };
  return (path, offset) => {
    let count = 0;
    for (const scripts of processes)
      for (const script of scripts.get(pathToFileURL(path).href) ?? []) count += countIn(script, offset);
    return count;
  };
}

/**
 * Runs a command with both and gives every line about which they do not agree.
 * `isWanted` chooses the files; everything else is `spawnSync` options.
 */
export function compareCoverage(command, { cwd, scratch, isWanted = () => true, env = process.env }) {
  const options = { cwd, encoding: 'utf8', maxBuffer: 1 << 30, timeout: 900_000 };
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  const plain = spawnSync(command[0], command.slice(1), {
    ...options,
    env: { ...env, NODE_V8_COVERAGE: scratch },
  });
  const recorded = spawnSync(process.execPath, [CLI, '--quiet', ...command], { ...options, env });
  if (plain.status !== recorded.status)
    throw new Error(
      `exit code ${plain.status} without howcome, ${recorded.status} with it: ${recorded.stderr}`,
    );

  const countAt = v8Counts(scratch);
  const run = new Run(readRecording(lastRun(cwd)));
  const entries = run.all.flatMap((investigation) =>
    investigation.trace.header.files.map((file) => ({ investigation, file })),
  );
  let lines = 0;
  const different = [];
  for (const [path, loaded] of Map.groupBy(entries, ({ file }) => file.path)) {
    if (!isWanted(path)) continue;
    const [{ investigation, file }] = loaded;
    const { trace } = investigation;
    const marks = Map.groupBy(file.marks, ([, start]) => trace.placeAt(file, start).line);
    for (const [line, here] of [...marks].sort(([x], [y]) => x - y)) {
      const said = loaded.map((entry) => entry.investigation.reach(entry.file).at(line));
      if (said.some(({ kind }) => kind === 'unrecorded')) continue;
      lines++;
      const isRun = said.some(
        (reached) => reached.kind === 'ran' || (reached.kind === 'function' && reached.times > 0),
      );
      const counts = here.map(([, start]) => countAt(path, start));
      if (isRun === counts.some((count) => count > 0)) continue;
      different.push({
        path,
        line,
        said: isRun,
        v8: Math.max(...counts),
        code: trace.lineText(file, line).trim(),
      });
    }
  }
  return { lines, different };
}
