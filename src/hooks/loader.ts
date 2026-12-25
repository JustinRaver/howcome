import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instrument, NotRecordable } from '../instrument/index.js';
import { sourceMap } from '../instrument/layout.js';
import type { Recorder } from '../runtime/recorder.js';
import type { TraceFile } from '../trace/format.js';
import { isTypeScript, toJavaScript } from './source.js';

export interface LoaderOptions {
  root: string;
  /** Packages in `node_modules` that are recorded too. */
  include: string[];
}

/** Rewrites the program's files while Node loads them. */
export class Loader {
  readonly files: TraceFile[] = [];
  readonly notRecorded: { path: string; reason: string }[] = [];
  private readonly resolutions = new Map<string, string>();
  private readonly ownFolder = dirname(dirname(fileURLToPath(import.meta.url))) + sep;

  constructor(
    private readonly recorder: Recorder,
    private readonly options: LoaderOptions,
  ) {
    recorder.resolve = (source, parent) => this.resolutions.get(`${parent}\n${source}`);
  }

  install(): void {
    registerHooks({
      resolve: (specifier, context, nextResolve) => {
        const result = nextResolve(specifier, context);
        if (context.parentURL) this.resolutions.set(`${context.parentURL}\n${specifier}`, result.url);
        return result;
      },
      load: (url, context, nextLoad) => {
        const result = nextLoad(url, context);
        if (!url.startsWith('file:') || !this.isRecorded(url)) return result;
        const { format } = result;
        if (format === 'json' || format === 'wasm' || format === 'addon' || format === 'builtin')
          return result;
        const path = fileURLToPath(url);
        const text = result.source ? textOf(result.source) : readFileSync(path, 'utf8');
        const isModule = format === 'module' || format === 'module-typescript';
        const code = this.rewrite(url, path, text, isModule ? 'module' : 'commonjs');
        if (code === null) return result;
        return { ...result, format: isModule ? 'module' : 'commonjs', source: code, shortCircuit: true };
      },
    });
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
      const js = isTypeScript(path) ? toJavaScript(text, path, goal === 'module') : { code: text };
      const siteBase = recorder.sites.length;
      const result = instrument(js.code, { goal, moduleIndex: recorder.modules.length, siteBase });
      for (const site of result.sites) recorder.sites.push(site);
      recorder.addModule(url, result.links);
      const original = js.lines ? { path, lines: js.lines, source: text } : undefined;
      this.files.push({
        path,
        source: js.code,
        siteBase,
        sites: result.sites,
        goal,
        ...(original ? { original } : {}),
      });
      const map = Buffer.from(sourceMap(url, js.code, result.mappings)).toString('base64');
      return `${result.code}\n//# sourceMappingURL=data:application/json;base64,${map}`;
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

  /** What the programmer wrote for the function or class at a site. */
  functionText(site: number): string {
    const file = this.files.find((f) => site >= f.siteBase && site < f.siteBase + f.sites.length)!;
    const [, start, end] = file.sites[site - file.siteBase]!;
    return file.source.slice(start, end);
  }
}

const textOf = (source: string | ArrayBuffer | NodeJS.TypedArray): string =>
  typeof source === 'string' ? source : new TextDecoder().decode(source);
