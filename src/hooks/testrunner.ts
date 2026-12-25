import { types } from 'node:util';

const { getOwnPropertyDescriptors, getPrototypeOf } = Object;

type Functions = Record<string, unknown>;
const KINDS = ['test', 'it', 'describe', 'suite'];
const VARIANTS = ['skip', 'todo', 'only', 'expectFailure'];
const HOOKS = ['before', 'after', 'beforeEach', 'afterEach'];

/**
 * Whether a function is one of `node:test` that reports the place of its caller. Node takes that from the frame
 * below, where the recorder must not be.
 */
export function asksForCaller(): (fn: unknown, self: unknown) => boolean {
  let known: Set<unknown> | null = null;
  return (fn, self) => {
    if (!known) {
      // Asking for the module would load it, and with it the test runner.
      const { moduleLoadList } = process as unknown as { moduleLoadList: string[] };
      if (!moduleLoadList.includes('NativeModule test')) return false;
      const module = process.getBuiltinModule('node:test') as unknown as Functions;
      const kinds = KINDS.map((name) => module[name] as Functions);
      const variants = kinds.flatMap((kind) => VARIANTS.map((name) => kind[name]));
      known = new Set([...kinds, ...variants, ...HOOKS.map((name) => module[name])]);
    }
    return known.has(fn) || isOfContext(fn, self);
  };
}

/** `t.test` and `t.before`; their class is not public. */
function isOfContext(fn: unknown, self: unknown): boolean {
  if (typeof self !== 'object' || self === null || types.isProxy(self)) return false;
  const prototype = getPrototypeOf(self) as object | null;
  const own = prototype && !types.isProxy(prototype) ? getOwnPropertyDescriptors(prototype) : {};
  const value = (name: string): unknown => (own as PropertyDescriptorMap)[name]?.value;
  const maker = value('constructor') as { name?: unknown } | undefined;
  return maker?.name === 'TestContext' && ['test', ...HOOKS].some((name) => value(name) === fn);
}
