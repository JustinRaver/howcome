import { types } from 'node:util';
import { SafeMap, valueIn } from '../runtime/safe.js';

const { getPrototypeOf } = Object;

type Functions = Record<string, unknown>;
const KINDS = ['test', 'it', 'describe', 'suite'];
const VARIANTS = ['skip', 'todo', 'only', 'expectFailure'];
const HOOKS = ['before', 'after', 'beforeEach', 'afterEach'];

/**
 * Whether a function is one of `node:test` that reports the place of its caller. Node takes that from the frame
 * below, where the recorder must not be.
 */
export function asksForCaller(): (fn: unknown, self: unknown) => boolean {
  let known: Map<unknown, true> | null = null;
  let looked = 0;
  return (fn, self) => {
    if (!known) {
      // Asking for the module would load it, and with it the test runner.
      const { moduleLoadList } = process as unknown as { moduleLoadList: string[] };
      // This runs for every call, so only what Node has loaded since the last one is looked at. No method is used,
      // because the program can have put a recorded function in its place, whose call would ask here again.
      while (looked < moduleLoadList.length && moduleLoadList[looked] !== 'NativeModule test') looked++;
      if (looked === moduleLoadList.length) return false;
      const module = process.getBuiltinModule('node:test') as unknown as Functions;
      known = new SafeMap();
      for (let i = 0; i < KINDS.length; i++) {
        const kind = module[KINDS[i]!] as Functions;
        known.set(kind, true);
        for (let j = 0; j < VARIANTS.length; j++) known.set(kind[VARIANTS[j]!], true);
      }
      for (let i = 0; i < HOOKS.length; i++) known.set(module[HOOKS[i]!], true);
    }
    return known.has(fn) || isOfContext(fn, self);
  };
}

/** `t.test` and `t.before`; their class is not public. */
function isOfContext(fn: unknown, self: unknown): boolean {
  if (typeof self !== 'object' || self === null || types.isProxy(self)) return false;
  const prototype = getPrototypeOf(self) as object | null;
  if (!prototype || types.isProxy(prototype)) return false;
  const maker = valueIn(prototype, 'constructor');
  if (typeof maker !== 'function' || valueIn(maker, 'name') !== 'TestContext') return false;
  for (let i = 0; i < HOOKS.length; i++) if (valueIn(prototype, HOOKS[i]!) === fn) return true;
  return valueIn(prototype, 'test') === fn;
}
