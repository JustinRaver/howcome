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
import { type RecordSettings, SETTINGS_VARIABLE } from './settings.js';
import { crashReport, hideRecorderFrames } from './stack.js';

function start(settings: RecordSettings): void {
  const recorder = new Recorder(Math.max(2, Math.ceil(settings.events / CHUNK_SIZE)));
  Object.defineProperty(globalThis, Symbol.for(RECORDER_KEY), { value: recorder, enumerable: false });
  const loader = new Loader(recorder, settings);
  const failures = new Failures(recorder);
  const startedAt = Date.now();
  loader.install();
  recorder.codeAt = (site) => loader.codeAt(site);
  restoreFunctionText(recorder);
  hideRecorderFrames(new URL('..', import.meta.url).href, (error) => recorder.noteOverflow(error));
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
  const save = (): void => {
    if (saved || (loader.files.length === 0 && loader.notRecorded.length === 0)) return;
    saved = true;
    mkdirSync(settings.folder, { recursive: true });
    writeTrace(join(settings.folder, `${process.pid}-${threadId}.trace`), recorder.log, recorder.heap, {
      argv: process.argv,
      cwd: process.cwd(),
      pid: process.pid,
      parent: isMainThread ? process.ppid : process.pid,
      thread: threadId,
      startedAt,
      files: loader.files,
      notRecorded: loader.notRecorded,
      failures: failures.list(),
    });
  };
  process.on('exit', save);
  if (!isMainThread) return;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const onSignal = (): void => {
      // With other listeners the program decides itself whether it ends.
      if (process.listenerCount(signal) > 1) return;
      save();
      process.removeListener(signal, onSignal);
      process.kill(process.pid, signal);
    };
    process.on(signal, onSignal);
  }
}

const settings = process.env[SETTINGS_VARIABLE];
if (settings) start(JSON.parse(settings) as RecordSettings);
