import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RecordSettings, SETTINGS_VARIABLE } from '../hooks/settings.js';
import { TRACE_FOLDER } from '../trace/format.js';

export interface RunOptions {
  include: string[];
  events: number;
}

export const lastRun = (root: string): string => join(root, TRACE_FOLDER, 'last');

const RESULT = 'result.json';

/** Clears the traces of the last run and gives the environment in which Node processes record themselves. */
export function recordingEnvironment(root: string, options: RunOptions): NodeJS.ProcessEnv {
  const folder = lastRun(root);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, TRACE_FOLDER, '.gitignore'), '*\n');
  const settings: RecordSettings = { root, folder, ...options };
  const preload = fileURLToPath(new URL('../hooks/preload.cjs', import.meta.url));
  const flag = `--require ${JSON.stringify(preload)}`;
  return {
    ...process.env,
    NODE_OPTIONS: process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ${flag}` : flag,
    [SETTINGS_VARIABLE]: JSON.stringify(settings),
  };
}

/** Whether the command of the last recorded run failed. A process cannot always tell this about itself. */
export function lastRunFailed(root: string): boolean {
  const file = join(lastRun(root), RESULT);
  // Without the file howcome itself was stopped before the command ended.
  if (!existsSync(file)) return true;
  const { exitCode } = JSON.parse(readFileSync(file, 'utf8')) as { exitCode: number };
  return exitCode !== 0;
}

/** Runs a command so that every Node process in it records itself. Resolves to the exit code of the command. */
export function record(command: string[], root: string, options: RunOptions): Promise<number> {
  const env = recordingEnvironment(root, options);
  const child = spawn(command[0]!, command.slice(1), { stdio: 'inherit', env });
  // The terminal sends these to the program as well; howcome has to stay to give its answer.
  const ignore = (): void => {};
  process.on('SIGINT', ignore);
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      process.removeListener('SIGINT', ignore);
      const exitCode = code ?? 128 + (signal ? constants.signals[signal] : 0);
      writeFileSync(join(lastRun(root), RESULT), JSON.stringify({ exitCode }));
      resolve(exitCode);
    });
  });
}
