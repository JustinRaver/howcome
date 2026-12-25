import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setSourceMapsSupport } from 'node:module';
import { runInThisContext } from 'node:vm';
import { isMainThread, threadId } from 'node:worker_threads';
import { RECORDER_NAME } from '../instrument/index.js';
import { CHUNK_SIZE } from '../runtime/log.js';
import { restoreFunctionText } from '../runtime/function-text.js';
import { Builtins, USED_WHILE_RUNNING } from '../runtime/builtins.js';
import { Recorder } from '../runtime/recorder.js';
import { List } from '../runtime/safe.js';
import type { ClockHeader } from '../answer/local-time.js';
import type { Failure, TraceFile, TraceHeader } from '../trace/format.js';
import { RUNNING, saveTrace, TRACE } from '../trace/folder.js';
import { reportCrashes } from './crash.js';
import { type EnginePlace, EngineErrors } from './engine-errors.js';
import { Loader } from './loader.js';
import { Failures } from './failures.js';
import { type RecordSettings, SETTINGS_VARIABLE } from './settings.js';
import { asksForCaller } from './testrunner.js';
import { withOriginalCode } from './original.js';
import { hideRecorderFrames } from './stack.js';
import { Stop } from './stop.js';

const { parse } = JSON;
const { ceil, max } = Math;
const { defineProperty } = Object;
const { apply } = Reflect;
const { DateTimeFormat } = Intl;

/** Records one process, or one worker thread, from its start to its end. */
class Session {
  /** Made before the program can change anything. */
  private readonly builtins = new Builtins(USED_WHILE_RUNNING);
  private readonly recorder: Recorder;
  private readonly loader: Loader;
  private readonly failures: Failures;
  private readonly engineErrors: EngineErrors;
  private readonly startedAt = Date.now();
  private readonly zone = process.env.TZ;
  private readonly name = `${process.pid}-${threadId}`;
  private stopped: TraceHeader['stopped'];

  constructor(private readonly settings: RecordSettings) {
    this.recorder = new Recorder(max(2, ceil(settings.events / CHUNK_SIZE)));
    this.loader = new Loader(this.recorder, settings, this.builtins);
    this.engineErrors = new EngineErrors(this.recorder, undefined, (work) => this.builtins.during(work));
    this.failures = new Failures(this.recorder, () => this.engineErrors.isBlind);
  }

  start(): void {
    const { recorder, loader, failures, engineErrors, builtins } = this;
    // A variable of the global scope is no property of `globalThis`, so the program cannot come across it.
    runInThisContext(`let ${RECORDER_NAME}`);
    (runInThisContext(`(value) => { ${RECORDER_NAME} = value; }`) as (value: Recorder) => void)(recorder);
    loader.onFile = (path) => appendFileSync(this.path(RUNNING), `${path}\n`);
    loader.onAdded = (added, url) => engineErrors.add(added, url, added.file.path);
    loader.install();
    recorder.codeAt = (site) => loader.codeAt(site);
    recorder.originalText = (message) => builtins.during(() => withOriginalCode(message, recorder.codeAt));
    recorder.asksForCaller = asksForCaller();
    restoreFunctionText(recorder);
    hideRecorderFrames(
      new URL('..', import.meta.url).href,
      (name) => loader.isTranslated(name),
      (error, trace) => {
        recorder.noteOverflow(error);
        const places: EnginePlace[] = new List();
        for (let i = 0; i < trace.length; i++) places[i] = placeOf(trace[i]!);
        engineErrors.onStack(error, places);
      },
      () => loader.hasOtherHooks,
      builtins,
    );
    engineErrors.start();
    // Without that, stack traces are printed as if there were no maps; see `hideRecorderFrames`.
    const isWanted = this.settings.sourceMaps;
    setSourceMapsSupport(true, { nodeModules: isWanted, generatedCode: isWanted });
    reportCrashes(failures, loader, this.builtins);
    this.saveAtExit();
    if (isMainThread)
      new Stop(this.settings.folder, recorder.log, (stopped) => {
        this.stopped = stopped;
        this.save();
      }).watch();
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
      void defineProperty(process, name, {
        value,
        configurable: true,
        writable: true,
        enumerable: false,
      });
    replace('emit', function (this: NodeJS.Process, ...args: Parameters<typeof emit>): boolean {
      try {
        return apply(emit, this, args) as boolean;
      } finally {
        if (args[0] === ('exit' as string)) save();
      }
    });
    replace('reallyExit', function (this: NodeJS.Process, code: number): never {
      save();
      return apply(reallyExit, this, [code]) as never;
    });
  }

  /** Tools like tsx can prepare a file and then run another copy of it: only a copy that ran counts. */
  private loadedFiles(): TraceFile[] {
    const { modules } = this.recorder;
    const files = this.loader.files.map((file, i) => ({ ...file, counts: [...(modules[i]!.counts ?? [])] }));
    const isRun = (_: TraceFile, i: number): boolean => modules[i]!.counts !== null;
    const ran = new Set(files.filter(isRun).map(({ path }) => path));
    return files.filter((file, i) => isRun(file, i) || !ran.has(file.path));
  }

  private isSaved = false;
  private save(): void {
    const { loader } = this;
    if (this.isSaved || (loader.files.length === 0 && loader.notRecorded.length === 0)) return;
    this.isSaved = true;
    // Reads properties of errors, so code of the program can run here.
    const failures = this.failures.list();
    this.builtins.during(() => this.write(failures));
  }

  private write(failures: Failure[]): void {
    const { recorder, loader, stopped } = this;
    mkdirSync(this.settings.folder, { recursive: true });
    saveTrace(this.path(TRACE), recorder.log, recorder.heap, {
      argv: process.argv,
      cwd: process.cwd(),
      pid: process.pid,
      parent: isMainThread ? process.ppid : process.pid,
      thread: threadId,
      startedAt: this.startedAt,
      files: this.loadedFiles(),
      notRecorded: loader.notRecorded,
      failures,
      ...clock(this.zone),
      ...(stopped ? { stopped } : {}),
    });
    rmSync(this.path(RUNNING), { force: true });
  }
}

const placeOf = (frame: NodeJS.CallSite): EnginePlace => ({
  name: frame.getScriptNameOrSourceURL() ?? '',
  line: frame.getLineNumber() ?? 1,
  column: frame.getColumnNumber() ?? 1,
  isAsync: frame.isAsync(),
});

/** The time zone of the program; nothing when the program has changed it. */
const clock = (zoneAtStart: string | undefined): Pick<ClockHeader, 'timeZone'> =>
  process.env.TZ === zoneAtStart ? { timeZone: new DateTimeFormat().resolvedOptions().timeZone } : {};

const settings = process.env[SETTINGS_VARIABLE];
if (settings) new Session(parse(settings) as RecordSettings).start();
