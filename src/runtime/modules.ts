import { List, Numbers, SafeMap, SafeWeakMap } from './safe.js';
import type { ImportRecord, ModuleLinks } from '../instrument/index.js';
import type { Slots } from './heap.js';
import { shadowOf } from './heap.js';
import { Iteration } from './iteration.js';
import { EventKind } from '../trace/kinds.js';
import { isObject } from './core.js';

const { hasOwn } = Object;
const { apply } = Reflect;

interface CommonJsModule {
  exports: unknown;
  filename: string;
}

/** A file that runs with recording. */
export interface RecordedModule {
  url: string;
  links: ModuleLinks;
  exports: Record<string, () => number>;
  defaultOrigin: number;
  commonjs: CommonJsModule | null;
  /** How often each mark of the file was reached. */
  counts: Float64Array | null;
  /** Import source → module it leads to, filled when first needed. */
  resolved: Map<string, RecordedModule | null>;
}

/** Origins that cross file borders through imports, exports, `require` and global variables. */
export class Modules extends Iteration {
  readonly modules: RecordedModule[] = new List();
  readonly byUrl = new SafeMap<string, RecordedModule>();
  /** Set by the loader hook: where an import of a file leads. */
  resolve: (source: string, parentUrl: string) => string | undefined = () => undefined;
  readonly globals = new SafeMap<string, number>();

  addModule(url: string, links: ModuleLinks): number {
    const module: RecordedModule = {
      url,
      links,
      exports: {},
      defaultOrigin: 0,
      commonjs: null,
      counts: null,
      resolved: new SafeMap(),
    };
    this.byUrl.set(url, module);
    this.modules[this.modules.length] = module;
    return this.modules.length - 1;
  }

  /** The counters of a file, which its code increases itself. */
  counts(index: number, length: number): Float64Array {
    return (this.modules[index]!.counts = new Numbers(length));
  }

  module(index: number, exports: Record<string, () => number>): void {
    this.modules[index]!.exports = exports;
  }

  private readonly recorded = new SafeWeakMap<CommonJsModule, true>();

  commonjs(index: number, module: CommonJsModule, require: NodeJS.Require): void {
    const own = this.modules[index]!;
    own.commonjs = module;
    this.recorded.set(module, true);
    this.models.set(require, (recorder, frame) => {
      const value = apply(require, frame.self, frame.args) as unknown;
      const target = require.cache[resolveQuietly(require, frame.args[0])] as CommonJsModule | undefined;
      const shadow = target ? shadowOf(target) : undefined;
      if (shadow) recorder.moved = this.slot(shadow, 'exports');
      // A module that is not recorded keeps what it exports, and can change it at any time.
      if (isObject(value) && !(target && this.recorded.has(target))) this.heap.release(value, frame.id, true);
      return value;
    });
  }

  exportDefault(index: number, value: unknown, origin: number): unknown {
    this.modules[index]!.defaultOrigin = origin;
    return value;
  }

  imported(index: number, local: string, value: unknown): unknown {
    const own = this.modules[index]!;
    this.o = this.importOrigin(own, own.links.imports[local]!, 0);
    return value;
  }

  private target(from: RecordedModule, source: string): RecordedModule | null {
    let found = from.resolved.get(source);
    if (found === undefined) {
      const url = this.resolve(source, from.url);
      found = (url && this.byUrl.get(url)) || null;
      from.resolved.set(source, found);
    }
    return found;
  }

  private importOrigin(from: RecordedModule, record: ImportRecord, depth: number): number {
    const target = this.target(from, record.source);
    if (!target || record.name === '*' || depth > 20) return 0;
    return this.exportOrigin(target, record.name, depth);
  }

  private exportOrigin(module: RecordedModule, name: string, depth: number): number {
    if (module.commonjs) {
      const own = shadowOf(module.commonjs);
      if (!own) return 0;
      if (name === 'default') return this.slot(own, 'exports');
      const exported = module.commonjs.exports;
      const shadow = isObject(exported) ? shadowOf(exported) : undefined;
      return shadow ? this.slot(shadow, name) : 0;
    }
    const { exports, links } = module;
    if (hasOwn(exports, name)) return exports[name]!();
    if (name === 'default') return module.defaultOrigin;
    if (hasOwn(links.reexports, name)) return this.importOrigin(module, links.reexports[name]!, depth + 1);
    for (let i = 0; i < links.stars.length; i++) {
      const target = this.target(module, links.stars[i]!);
      const origin = target ? this.exportOrigin(target, name, depth + 1) : 0;
      if (origin) return origin;
    }
    return 0;
  }

  globalOrigin(name: string, otherwise: number): number {
    return this.globals.get(name) ?? otherwise;
  }

  globalWrite(s: number, d: number, name: string, value: unknown, origin: number): unknown {
    this.globals.set(name, (this.o = this.log.write(EventKind.Assign, s, d, origin, 0, 0, value)));
    return value;
  }
}

function resolveQuietly(require: NodeJS.Require, request: unknown): string {
  try {
    return require.resolve(request as string);
  } catch {
    return '';
  }
}

export type { Slots };
