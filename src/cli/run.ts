import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

/** Runs a command so that every Node process in it records itself. Resolves to the exit code of the command. */
export function record(command: string[], root: string, options: RunOptions): Promise<number> {
  const folder = lastRun(root);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, TRACE_FOLDER, '.gitignore'), '*\n');
  const settings: RecordSettings = { root, folder, ...options };
  const preload = fileURLToPath(new URL('../hooks/preload.cjs', import.meta.url));
  const flag = `--require ${JSON.stringify(preload)}`;
  const child = spawn(command[0]!, command.slice(1), {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_OPTIONS: process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ${flag}` : flag,
      [SETTINGS_VARIABLE]: JSON.stringify(settings),
    },
  });
  // The terminal sends these to the program as well; howcome has to stay to give its answer.
  const ignore = (): void => {};
  process.on('SIGINT', ignore);
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      process.removeListener('SIGINT', ignore);
      resolve(code ?? 128 + (signal ? constants.signals[signal] : 0));
    });
  });
}
