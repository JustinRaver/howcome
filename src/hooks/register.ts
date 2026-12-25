import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setSourceMapsSupport } from 'node:module';
import { isMainThread, threadId } from 'node:worker_threads';
import { RECORDER_KEY } from '../instrument/index.js';
import { CHUNK_SIZE } from '../runtime/log.js';
import { restoreFunctionText } from '../runtime/function-text.js';
import { Recorder } from '../runtime/recorder.js';
import { writeTrace } from '../trace/write.js';
import { Loader } from './loader.js';
import { Failures } from './failures.js';
import { crashReport, hideRecorderFrames } from './stack.js';

/** Settings that `howcome run` passes to every process of the program. */
export interface RecordSettings {
  root: string;
  /** Folder for the traces of this run. */
  folder: string;
  include: string[];
  /** Number of events that are kept in memory. */
  events: number;
}

export const SETTINGS_VARIABLE = 'HOWCOME_SETTINGS';

function start(settings: RecordSettings): void {
  const recorder = new Recorder(Math.max(2, Math.ceil(settings.events / CHUNK_SIZE)));
  Object.defineProperty(globalThis, Symbol.for(RECORDER_KEY), { value: recorder, enumerable: false });
  const loader = new Loader(recorder, settings);
  const failures = new Failures(recorder);
  const startedAt = Date.now();
  loader.install();
  restoreFunctionText(recorder, (site) => loader.functionText(site));
  hideRecorderFrames(new URL('../runtime/', import.meta.url).href);
  setSourceMapsSupport(true, { nodeModules: false, generatedCode: false });
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    if (process.listenerCount('uncaughtException') > 0) return;
    failures.crashed(error);
    const report =
      origin === 'uncaughtException' ? crashReport(error, (f, l) => loader.sourceLine(f, l)) : null;
    if (report === null) return;
    process.stderr.write(report);
    process.exit(1);
  });

  let saved = false;
  const save = (exitCode: number): void => {
    if (saved || loader.files.length === 0) return;
    saved = true;
    mkdirSync(settings.folder, { recursive: true });
    writeTrace(join(settings.folder, `${process.pid}-${threadId}.trace`), recorder.log, recorder.heap, {
      argv: process.argv,
      cwd: process.cwd(),
      pid: process.pid,
      thread: threadId,
      startedAt,
      exitCode,
      files: loader.files,
      notRecorded: loader.notRecorded,
      failures: failures.list(exitCode),
    });
  };
  process.on('exit', (code) => save(code));
  if (!isMainThread) return;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const onSignal = (): void => {
      // With other listeners the program decides itself whether it ends.
      if (process.listenerCount(signal) > 1) return;
      save(128);
      process.removeListener(signal, onSignal);
      process.kill(process.pid, signal);
    };
    process.on(signal, onSignal);
  }
}

const settings = process.env[SETTINGS_VARIABLE];
if (settings) start(JSON.parse(settings) as RecordSettings);
