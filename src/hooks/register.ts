import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setSourceMapsSupport } from 'node:module';
import { isMainThread, threadId } from 'node:worker_threads';
import { RECORDER_KEY } from '../instrument/index.js';
import { CHUNK_SIZE } from '../runtime/log.js';
import { restoreFunctionText } from '../runtime/function-text.js';
import { Recorder } from '../runtime/recorder.js';
import type { TraceHeader } from '../trace/format.js';
import { RUNNING, STOP, TRACE } from '../trace/folder.js';
import { writeTrace } from '../trace/write.js';
import { reportCrashes } from './crash.js';
import { Loader } from './loader.js';
import { Failures } from './failures.js';
import { type RecordSettings, SETTINGS_VARIABLE } from './settings.js';
import { hideRecorderFrames } from './stack.js';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
type Signal = (typeof SIGNALS)[number];

/** Records one process, or one worker thread, from its start to its end. */
class Session {
  private readonly recorder: Recorder;
  private readonly loader: Loader;
  private readonly failures: Failures;
  private readonly startedAt = Date.now();
  private readonly name = `${process.pid}-${threadId}`;
  private stopped: TraceHeader['stopped'];

  constructor(private readonly settings: RecordSettings) {
    this.recorder = new Recorder(Math.max(2, Math.ceil(settings.events / CHUNK_SIZE)));
    this.loader = new Loader(this.recorder, settings);
    this.failures = new Failures(this.recorder);
  }

  start(): void {
    const { recorder, loader, failures } = this;
    Object.defineProperty(globalThis, Symbol.for(RECORDER_KEY), { value: recorder, enumerable: false });
    loader.onFile = (path) => appendFileSync(this.path(RUNNING), `${path}\n`);
    loader.install();
    recorder.codeAt = (site) => loader.codeAt(site);
    restoreFunctionText(recorder);
    hideRecorderFrames(new URL('..', import.meta.url).href, (error) => recorder.noteOverflow(error));
    setSourceMapsSupport(true, { nodeModules: false, generatedCode: false });
    reportCrashes(failures, loader);
    this.saveAtExit();
    recorder.log.onChunk = () => this.obeyStop();
    if (isMainThread) for (const signal of SIGNALS) process.on(signal, () => this.onSignal(signal));
  }

  private path(ending: string): string {
    return join(this.settings.folder, this.name + ending);
  }

  /**
   * Saves after all `exit` listeners of the program, because they run recorded code too. One of them can call
   * `process.exit` itself, and then Node goes on to `reallyExit` directly.
   */
  private saveAtExit(): void {
    const { emit } = process;
    const { reallyExit } = process as unknown as { reallyExit: (code: number) => never };
    const save = (): void => this.save();
    const replace = (name: 'emit' | 'reallyExit', value: unknown): void =>
      void Object.defineProperty(process, name, {
        value,
        configurable: true,
        writable: true,
        enumerable: false,
      });
    replace('emit', function (this: NodeJS.Process, ...args: Parameters<typeof emit>): boolean {
      try {
        return Reflect.apply(emit, this, args) as boolean;
      } finally {
        if (args[0] === ('exit' as string)) save();
      }
    });
    replace('reallyExit', function (this: NodeJS.Process, code: number): never {
      save();
      return Reflect.apply(reallyExit, this, [code]) as never;
    });
  }

  private onSignal(signal: Signal): void {
    // With other listeners the program decides itself whether it ends.
    if (process.listenerCount(signal) > 1) return;
    this.end(signal);
  }

  /** A program in an endless loop never gets to its signal handlers, so howcome leaves a file for it. */
  private obeyStop(): void {
    const path = join(this.settings.folder, STOP);
    if (!isMainThread || !existsSync(path)) return;
    const signal = readFileSync(path, 'utf8') as Signal;
    if (SIGNALS.includes(signal)) this.onSignal(signal);
  }

  private end(signal: Signal): void {
    this.stopped = { signal, event: this.recorder.log.nextId - 1 };
    this.save();
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  }

  private isSaved = false;
  private save(): void {
    const { recorder, loader, stopped } = this;
    if (this.isSaved || (loader.files.length === 0 && loader.notRecorded.length === 0)) return;
    this.isSaved = true;
    mkdirSync(this.settings.folder, { recursive: true });
    writeTrace(this.path(TRACE), recorder.log, recorder.heap, {
      argv: process.argv,
      cwd: process.cwd(),
      pid: process.pid,
      parent: isMainThread ? process.ppid : process.pid,
      thread: threadId,
      startedAt: this.startedAt,
      files: loader.files.map((file, i) => ({ ...file, counts: [...(recorder.modules[i]!.counts ?? [])] })),
      notRecorded: loader.notRecorded,
      failures: this.failures.list(),
      ...(stopped ? { stopped } : {}),
    });
    rmSync(this.path(RUNNING), { force: true });
  }
}

const settings = process.env[SETTINGS_VARIABLE];
if (settings) new Session(JSON.parse(settings) as RecordSettings).start();
