import { readFileSync } from 'node:fs';
import NodeModule, { type RegisterHooksOptions, syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { instrument, NotRecordable, RECORDER_NAME } from '../instrument/index.js';
import { LineIndex, originalPosition, sourceMap } from '../instrument/layout.js';
import type { Recorder } from '../runtime/recorder.js';
import type { TraceFile } from '../trace/format.js';
import { exportHints } from './exports.js';
import { fromTool, isTypeScript, type JavaScript, toJavaScript } from './source.js';

export interface LoaderOptions {
  root: string;
  /** Packages in `node_modules` that are recorded too. */
  include: string[];
}

type Compile = (this: NodeModule, code: string, path: string, ...rest: unknown[]) => unknown;

/** Rewrites the program's files while Node loads them. */
export class Loader {
  readonly files: TraceFile[] = [];
  readonly notRecorded: { path: string; reason: string }[] = [];
  /** Called with the path of every file that is going to run. */
  onFile: (path: string) => void = () => {};
  private readonly resolutions = new Map<string, string>();
  private readonly ownFolder = dirname(dirname(fileURLToPath(import.meta.url))) + sep;

  constructor(
    private readonly recorder: Recorder,
    private readonly options: LoaderOptions,
  ) {
    recorder.resolve = (source, parent) => this.resolutions.get(`${parent}\n${source}`);
  }

  install(): void {
    this.stayOutermost();
    this.watchCompile();
  }

  /**
   * The hooks that were registered last see the final code. Tools such as tsx register theirs later, so these ones
   * are registered again after each of them.
   */
  private stayOutermost(): void {
    const { registerHooks } = NodeModule;
    let own = registerHooks(this.hooks);
    NodeModule.registerHooks = (hooks) => {
      const result = registerHooks(hooks);
      own.deregister();
      own = registerHooks(this.hooks);
      return result;
    };
    syncBuiltinESMExports();
  }

  /** Tools that replace `require.extensions` read files themselves and hand their result to `_compile`. */
  private watchCompile(): void {
    const prototype = NodeModule.prototype as unknown as { _compile: Compile };
    const compile = prototype._compile;
    const rewrite = (code: string, path: string): string => {
      const url = pathToFileURL(path).href;
      const isKnown = code.includes(RECORDER_NAME) || this.notRecorded.some((f) => f.path === path);
      if (isKnown || !isAbsolute(path) || !this.isRecorded(url)) return code;
      return this.rewrite(url, path, code, 'commonjs') ?? code;
    };
    // The name appears in stack traces.
    prototype._compile = function _compile(code, path, ...rest) {
      const isCommonJs = typeof code === 'string' && rest[0] !== 'module';
      return compile.call(this, isCommonJs ? rewrite(code, path) : code, path, ...rest);
    };
  }

  private readonly hooks: RegisterHooksOptions = {
    resolve: (specifier, context, nextResolve) => {
      const result = nextResolve(specifier, context);
      if (context.parentURL) this.resolutions.set(`${context.parentURL}\n${specifier}`, result.url);
      return result;
    },
    load: (url, context, nextLoad) => {
      const result = nextLoad(url, context);
      if (!url.startsWith('file:') || !this.isRecorded(url)) return result;
      const { format } = result;
      if (format === 'json' || format === 'wasm' || format === 'addon' || format === 'builtin') return result;
      const path = fileURLToPath(url);
      const text = result.source ? textOf(result.source) : readFileSync(path, 'utf8');
      const isModule = format === 'module' || format === 'module-typescript';
      const code = this.rewrite(url, path, text, isModule ? 'module' : 'commonjs');
      if (code === null) return result;
      return { ...result, format: isModule ? 'module' : 'commonjs', source: code, shortCircuit: true };
    },
  };

  private isRecorded(url: string): boolean {
    const path = fileURLToPath(url);
    if (path.startsWith(this.ownFolder)) return false;
    const inPackages = path.lastIndexOf(`${sep}node_modules${sep}`);
    if (inPackages < 0) return true;
    const rest = path.slice(inPackages + `${sep}node_modules${sep}`.length).split(sep);
    const name = rest[0]!.startsWith('@') ? `${rest[0]!}/${rest[1] ?? ''}` : rest[0]!;
    return this.options.include.includes(name);
  }

  private rewrite(url: string, path: string, text: string, goal: 'module' | 'commonjs'): string | null {
    const { recorder } = this;
    try {
      const onDisk = readFileSync(path, 'utf8');
      let js: JavaScript = { code: text };
      if (text !== onDisk) js = fromTool(text);
      else if (isTypeScript(path)) js = toJavaScript(text, path, goal === 'module');
      const siteBase = recorder.sites.length;
      const { code, lines } = js;
      const index = new LineIndex(code);
      const lineOf = (offset: number): number => {
        const position = index.position(offset);
        return (lines ? originalPosition(lines, position) : position).line;
      };
      const result = instrument(code, { goal, moduleIndex: recorder.modules.length, siteBase, lineOf });
      for (const site of result.sites) recorder.sites.push(site);
      recorder.addModule(url, result.links);
      const original = js.lines ? { path, lines: js.lines, source: onDisk } : undefined;
      this.files.push({
        path,
        source: js.code,
        siteBase,
        sites: result.sites,
        marks: result.marks,
        counts: [],
        leftAlone: result.leftAlone,
        goal,
        ...(original ? { original } : {}),
      });
      this.onFile(path);
      const map = Buffer.from(sourceMap(url, js.code, result.mappings)).toString('base64');
      const hints = goal === 'commonjs' ? exportHints(js.code) : '';
      return `${result.code}${hints}\n//# sourceMappingURL=data:application/json;base64,${map}`;
    } catch (error) {
      // A file with a syntax error is passed on unchanged: Node reports the error itself.
      const reason =
        error instanceof NotRecordable ? error.message : `it could not be parsed: ${String(error)}`;
      this.notRecorded.push({ path, reason });
      return null;
    }
  }

  /** A line of a recorded file; lines count from 1. */
  sourceLine(name: string, line: number): string | undefined {
    const path = name.startsWith('file:') ? fileURLToPath(name) : name;
    const file = this.files.find((f) => f.path === path);
    return (file?.original?.source ?? file?.source)?.split('\n')[line - 1];
  }

  /** What the programmer wrote at a site. */
  codeAt(site: number): string {
    const file = this.files.find((f) => site >= f.siteBase && site < f.siteBase + f.sites.length)!;
    const [, start, end] = file.sites[site - file.siteBase]!;
    return file.source.slice(start, end);
  }
}

const textOf = (source: string | ArrayBuffer | NodeJS.TypedArray): string =>
  typeof source === 'string' ? source : new TextDecoder().decode(source);
