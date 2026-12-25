import { readFileSync } from 'node:fs';
import NodeModule, { type LoadFnOutput, type RegisterHooksOptions, syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NotRecordable, RECORDER_NAME } from '../instrument/index.js';
import { LineIndex, type Mapping, originalPosition, sourceMap } from '../instrument/layout.js';
import type { Builtins } from '../runtime/builtins.js';
import { hasText, isAtStart, SafeMap } from '../runtime/safe.js';
import type { Recorder } from '../runtime/recorder.js';
import type { TraceFile } from '../trace/format.js';
import { addFile, type Added, codeAt } from './add-file.js';
import { exportHints } from './exports.js';
import { fromTool, isTypeScript, type JavaScript, toJavaScript } from './source.js';

export interface LoaderOptions {
  root: string;
  /** Packages in `node_modules` that are recorded too. */
  include: string[];
}

const { apply } = Reflect;

type Compile = (this: NodeModule, code: string, path: string, ...rest: unknown[]) => unknown;

/** Rewrites the program's files while Node loads them. */
export class Loader {
  readonly files: TraceFile[] = [];
  hasOtherHooks = false;
  readonly notRecorded: { path: string; reason: string }[] = [];
  /** Called with the path of every file that is going to run. */
  onFile: (path: string) => void = () => {};
  /** Called with every file that was rewritten, and the URL that it was loaded from. */
  onAdded: (added: Added, url: string) => void = () => {};
  private readonly resolutions = new SafeMap<string, string>();
  private readonly ownFolder = dirname(dirname(fileURLToPath(import.meta.url))) + sep;

  constructor(
    private readonly recorder: Recorder,
    private readonly options: LoaderOptions,
    private readonly builtins: Builtins,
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
      this.hasOtherHooks = true;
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
    const rewrite = (code: string, path: string, isMain: boolean): string => {
      const url = pathToFileURL(path).href;
      if (!isAbsolute(path) || !this.isRecorded(url)) return code;
      const isTried = this.notRecorded.some((f) => f.path === path);
      if (!isTried) return this.rewrite(url, path, code, 'commonjs') ?? code;
      // A file with the syntax of a module that is loaded with `require`. Node loads the main file once more itself.
      return isMain ? code : (this.rewrite(url, path, code, 'module') ?? code);
    };
    // The name appears in stack traces.
    const { builtins } = this;
    prototype._compile = function _compile(...args) {
      const { 0: code, 1: path, 2: goal, length } = args;
      if (length > 1 && typeof code === 'string' && goal !== 'module' && !hasText(code, RECORDER_NAME)) {
        const isMain = this.id === '.';
        args[0] = builtins.during(() => rewrite(code, path, isMain));
      }
      return apply(compile, this, args);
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
      return isAtStart(url, 'file:') ? this.builtins.during(() => this.recorded(url, result)) : result;
    },
  };

  /** What runs instead of a file that Node has loaded. */
  private recorded(url: string, result: LoadFnOutput): LoadFnOutput {
    if (!this.isRecorded(url)) return result;
    const { format } = result;
    if (format === 'json' || format === 'wasm' || format === 'addon' || format === 'builtin') return result;
    const path = fileURLToPath(url);
    const text = result.source ? textOf(result.source) : readFileSync(path, 'utf8');
    const isModule = format === 'module' || format === 'module-typescript';
    const code = this.rewrite(url, path, text, isModule ? 'module' : 'commonjs');
    if (code === null) return result;
    return { ...result, format: isModule ? 'module' : 'commonjs', source: code, shortCircuit: true };
  }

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
      const { code, lines } = js;
      const index = new LineIndex(code);
      const lineOf = (offset: number): number => {
        const position = index.position(offset);
        return (lines ? originalPosition(lines, position) : position).line;
      };
      const original = js.lines ? { path, lines: js.lines, source: onDisk } : undefined;
      const added = addFile(
        recorder,
        url,
        { path, source: code, ...(original ? { original } : {}) },
        goal,
        lineOf,
      );
      this.files.push(added.file);
      this.onAdded(added, url);
      // Node first tries files as CommonJS when nothing says that they are modules.
      const tried = this.notRecorded.findIndex((f) => f.path === path);
      if (tried >= 0) this.notRecorded.splice(tried, 1);
      this.onFile(path);
      // Stack traces lead to the file, also when a tool has translated it before.
      const mappings = lines
        ? added.mappings.map(([line, column, ...from]): Mapping => {
            const place = originalPosition(lines, { line: from[0], column: from[1] });
            return [line, column, place.line, place.column];
          })
        : added.mappings;
      const map = Buffer.from(sourceMap(url, lines ? onDisk : js.code, mappings)).toString('base64');
      const hints = goal === 'commonjs' ? exportHints(js.code) : '';
      // Node names TypeScript files by their URL, in CommonJS as well.
      const named = text === onDisk && isTypeScript(path) ? `\n//# sourceURL=${url}` : '';
      return `${added.code}${hints}${named}\n//# sourceMappingURL=data:application/json;base64,${map}`;
    } catch (error) {
      // A file with a syntax error is passed on unchanged: Node reports the error itself.
      const reason =
        error instanceof NotRecordable ? error.message : `it could not be parsed: ${String(error)}`;
      this.notRecorded.push({ path, reason });
      return null;
    }
  }

  /** Whether the program is an ES module. */
  get isModule(): boolean {
    return this.files[0]?.goal === 'module';
  }

  /** Whether a tool or howcome itself had to translate the file, so that Node needs a source map for it. */
  isTranslated(name: string): boolean {
    const path = name.startsWith('file:') ? fileURLToPath(name) : name;
    return this.files.some((f) => f.path === path && !!f.original?.lines.length);
  }

  /** Where a site is, with the name that Node uses for the file; null when a tool has translated the file. */
  placeOf(site: number): { name: string; line: number; column: number } | null {
    const file = this.fileOf(site);
    if (file.original?.lines.length) return null;
    const [, start] = file.sites[site - file.siteBase]!;
    const { line, column } = new LineIndex(file.source).position(start);
    const isUrl = file.goal === 'module' || isTypeScript(file.path);
    return { name: isUrl ? pathToFileURL(file.path).href : file.path, line: line + 1, column: column + 1 };
  }

  private fileOf(site: number): TraceFile {
    return this.files.find((f) => site >= f.siteBase && site < f.siteBase + f.sites.length)!;
  }

  /** A line of a file of the program or of a package; lines count from 1. */
  sourceLine(name: string, line: number): string | undefined {
    const path = name.startsWith('file:') ? fileURLToPath(name) : name;
    const file = this.files.find((f) => f.path === path);
    const source = file
      ? (file.original?.source ?? file.source)
      : isAbsolute(path)
        ? textIn(path)
        : undefined;
    return source?.split('\n')[line - 1];
  }

  /** What the programmer wrote at a site. */
  codeAt(site: number): string {
    return codeAt(this.fileOf(site), site);
  }
}

function textIn(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

const textOf = (source: string | ArrayBuffer | NodeJS.TypedArray): string =>
  typeof source === 'string' ? source : new TextDecoder().decode(source);
