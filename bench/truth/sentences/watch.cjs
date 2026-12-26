// Loaded into the plain run: the functions that `instrument.mjs` calls. They do what the program does and note it.
// This file is not in strict mode, because the programs are not either: failed assignments stay silent.
const assert = require('node:assert');
const { writeFileSync } = require('node:fs');
const { isDeepStrictEqual, types } = require('node:util');
const { show } = require('../reference.mjs');

const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';
const shorten = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

const reports = {};
/** Changes that the package `other` made, and its calls so far. */
const calls = [];
const running = [];

const isDate = (value) => types.isDate(value) && !Number.isNaN(value.getTime());
const LOCAL = /^(get(?!UTC|Time$)|to(?!ISO|JSON|UTC|Prim))/;

let ids = 0;
const known = new WeakMap();
const idOf = (value) => {
  if (!isObject(value)) return 0;
  if (!known.has(value)) known.set(value, ++ids);
  return known.get(value);
};

/** Whether `goal` can be reached from a value through properties and entries. */
function reaches(from, goal, seen = new Set()) {
  if (from === goal) return true;
  if (!isObject(from) || seen.has(from) || types.isProxy(from)) return false;
  seen.add(from);
  const inside = Object.values(Object.getOwnPropertyDescriptors(from)).map((d) => d.value);
  if (types.isMap(from)) inside.push(...[...from].flat());
  if (types.isSet(from)) inside.push(...from);
  return inside.some((part) => reaches(part, goal, seen));
}

/** The builtin prototype that a value comes from when an object is used as a dictionary. */
function inheritedFrom(object, name, isCalled, isComputed) {
  if (!isObject(object) || types.isProxy(object) || Object.hasOwn(object, name)) return null;
  const own = Object.getPrototypeOf(object);
  const isArray = Array.isArray(object) && own === Array.prototype;
  if (!isArray && own !== Object.prototype) return null;
  if (isCalled && (isArray || !isComputed)) return null;
  if (isArray && Object.hasOwn(Array.prototype, name)) return 'Array.prototype';
  return Object.hasOwn(Object.prototype, name) ? 'Object.prototype' : null;
}

/** For a search without a result: what it looked for, and what it would have found with the other type. */
function foundOther(self, method, args, result) {
  if (args.length !== 1) return null;
  const [wanted] = args;
  const other = typeof wanted === 'number' ? `${wanted}` : typeof wanted === 'string' ? Number(wanted) : null;
  if (other === null || (typeof wanted === 'string' && `${other}` !== wanted)) return null;
  const isIn = (key) =>
    types.isMap(self) || types.isSet(self)
      ? /^(get|has)$/.test(method) && [...self.keys()].includes(key)
      : Array.isArray(self) && /^(includes|indexOf|lastIndexOf)$/.test(method) && self.includes(key);
  return !isIn(wanted) && isIn(other) && result !== true ? [show(wanted), show(other)] : null;
}

function isLooselyEqual(a, b) {
  try {
    assert.deepEqual(a, b);
    return true;
  } catch {
    return false;
  }
}

/** For all lists and Sets at the same places of two values: how often each element is in both of them. */
function comparedLists(a, b, isLoose, path = '', found = {}) {
  if (!isObject(a) || !isObject(b)) return found;
  const isList = Array.isArray(a) && Array.isArray(b);
  if (isList || (types.isSet(a) && types.isSet(b))) {
    const [first, second] = [[...a], [...b]];
    const areEqual = isLoose ? isLooselyEqual : isDeepStrictEqual;
    const count = (list, wanted) => list.filter((one) => areEqual(one, wanted)).length;
    const counts = (list, other) =>
      list.map((one) => ({ shown: show(one, 40), own: count(list, one), other: count(other, one) }));
    const lists = [counts(first, second), counts(second, first)];
    found[path] = {
      type: isList ? 'list' : 'Set',
      lists,
      isPermutation: lists.flat().every(({ own, other }) => own === other),
      moved: first.findIndex((one, i) => !areEqual(one, second[i])),
    };
  }
  for (const key of Object.keys(a)) {
    const step = isList ? `[${key}]` : `.${key}`;
    if (Object.hasOwn(b, key)) comparedLists(a[key], b[key], isLoose, path + step, found);
  }
  return found;
}

const SEARCHES = new Set(['find', 'findLast', 'findIndex', 'findLastIndex', 'filter', 'some', 'every']);
const MUTATORS = new Set([
  'splice',
  'push',
  'pop',
  'shift',
  'unshift',
  'reverse',
  'sort',
  'set',
  'delete',
  'add',
]);
/** A function that these get is an element and no callback. */
const TAKES_VALUES = new Set(['push', 'unshift', 'fill', 'includes', 'indexOf', 'lastIndexOf', 'concat']);
const BYTES_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const sizeOf = (object) => (Array.isArray(object) || types.isTypedArray(object) ? object.length : -1);

globalThis.__watch = (file) => {
  const records = (reports[file] = { at: {}, changes: [], versions: [], walks: [] });
  const note = (place, what, record) => {
    (records.at[`${place} ${what}`] ??= []).push(record);
    return record;
  };
  const value = (place, what, result) => {
    note(place, what, { value: show(result, 60), truth: !!result, id: idOf(result), rejected: false });
    return result;
  };

  /** How an array was gone over, and how long it was before and after that. */
  const walked = (name, count, before, after) => void records.walks.push({ name, count, before, after });

  /** Calls a function with a note of its arguments, its result and what its callbacks got. */
  function run(place, callee, code, written, self, fn, args, isNew) {
    const record = note(place, isNew ? 'new' : 'call', {
      args: args.map((arg, i) => written?.[i] ?? show(arg, 28)),
      callee,
      code: shorten(code.replace(/\s+/g, ' '), 40),
      self: self === undefined ? null : show(self, 30),
      isValueSelf:
        self !== undefined && self !== null && (!isObject(self) || sizeOf(self) >= 0 || types.isDate(self)),
      isArray: Array.isArray(self),
      other: null,
      objects: [self, ...args].map(idOf),
      outcome: 'open',
      callbacks: [],
      clock: LOCAL.test(callee.split('.').at(-1)) && isDate(self) ? clock(self) : null,
      after: null,
      compared: /^assert\.(strict\.)?deep/.test(callee)
        ? comparedLists(...args, callee === 'assert.deepEqual')
        : null,
    });
    const before = sizeOf(self);
    const method = callee.split('.').at(-1);
    if (MUTATORS.has(method) && isObject(self)) changes.push({ contents: idOf(self) });
    const isBuiltinArray =
      sizeOf(self) >= 0 && (fn === Array.prototype[method] || fn === BYTES_PROTOTYPE[method]);
    let given = args;
    if (isBuiltinArray && typeof args[0] === 'function' && !TAKES_VALUES.has(method)) {
      const [test] = args;
      const isReduce = /reduce/.test(callee);
      const watched = function (...got) {
        const own = {
          args: got.map((arg) => show(arg, 28)),
          element: got[isReduce ? 2 : 1],
          name: test.name,
          given: show(got[0], 40),
          method,
        };
        record.callbacks.push(own);
        const result = test.apply(this, got);
        own.value = show(result, 60);
        own.truth = !!result;
        return result;
      };
      given = [watched, ...args.slice(1)];
      record.isSearch = SEARCHES.has(method);
    }
    const isOther = typeof fn === 'function' && fn.isOther === true;
    if (isOther) calls.push({ file, code: record.code, got: args.concat(self === undefined ? [] : [self]) });
    running.push(record);
    try {
      const result = isNew ? Reflect.construct(fn, given) : Reflect.apply(fn, self, given);
      Object.assign(record, { outcome: 'returned', value: show(result, 60), id: idOf(result) });
      record.other = foundOther(self, method, args, result);
      record.gavePromise = types.isPromise(result);
      record.after = isObject(self) ? show(self, 60) : null;
      if (isBuiltinArray && record.callbacks.length > 0)
        walked(callee, record.callbacks.length, before, sizeOf(self));
      return result;
    } catch (error) {
      record.outcome = 'threw';
      throw error;
    } finally {
      running.pop();
    }
  }

  const read = (place, object, key, text, isCalled = false) => {
    const isKeyObject = isObject(key);
    const shownKey = show(key, 30);
    const name = typeof key === 'symbol' ? key : String(key);
    const result = object[name];
    const base = Object(object);
    const isPlain = isObject(object) && !types.isProxy(object);
    note(place, 'get', {
      value: show(result, 60),
      id: idOf(result),
      object: idOf(object),
      key: String(name),
      shownKey: isKeyObject ? shownKey : show(key, 30),
      isKeyObject,
      inheritedFrom: inheritedFrom(object, name, isCalled, /\[/.test(text)),
      text: shorten(text.replace(/\s+/g, ' '), 40),
      has: name in base,
      hasOwn: Object.hasOwn(base, name),
      size: sizeOf(object),
      kind: types.isPromise(object)
        ? 'promise'
        : object === process.env
          ? 'environment'
          : /^(Weak)?(Map|Set)$/.test(Object.prototype.toString.call(object).slice(8, -1))
            ? Object.prototype.toString.call(object).slice(8, -1)
            : 'other',
      hasEntry: isPlain && !types.isWeakMap(object) && typeof object.has === 'function' && object.has(name),
      names: isPlain && object !== process.env ? Object.getOwnPropertyNames(object) : [],
    });
    return result;
  };

  /** Number of a task → the versions that it read last. */
  const frames = new Map();
  /** Everything that was changed, so that a loop can tell what happened in its rounds. */
  const changes = [];
  const changesSince = (start) => [...new Set(changes.slice(start).map((one) => JSON.stringify(one)))];

  /** What a Date shows on the clock of this computer. */
  const clock = (date) => {
    const two = (number) => String(number).padStart(2, '0');
    const offset = -date.getTimezoneOffset();
    const sign = offset < 0 ? '-' : '+';
    const zone = `UTC${sign}${two(Math.floor(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`;
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return offset === 0 ? null : `${day} ${two(date.getHours())}:${two(date.getMinutes())} ${zone}`;
  };
  const latest = (place) => records.at[`${place} logical`].at(-1);

  return {
    value,
    right: (place) => void (latest(place).usesRight = true),
    joined(place, result) {
      const record = latest(place);
      if (record.usesRight) record.result = show(result, 60);
      return result;
    },
    changed: (change) => void changes.push(change),
    loop: () => changes.length,
    round(place, start, test) {
      const made = test ? null : changesSince(start).map((one) => JSON.parse(one));
      note(place, 'test', { value: show(test, 60), truth: !!test, made });
      return test;
    },
    get: read,
    parameters(passed, list) {
      for (const [place, name, position, isRest, hasDefault, now] of list) {
        const got = passed && !isRest ? passed[position] : now;
        note(name, 'assign', { value: show(now, 60), id: idOf(now) });
        note(place, 'parameter', {
          value: show(got, 60),
          now: show(now, 60),
          id: idOf(got),
          passed: passed && passed.length,
          isMissing: !!passed && !isRest && position >= passed.length,
          hasDefault,
          by: running.at(-1)?.code ?? null,
        });
      }
    },
    call: (place, callee, code, written, fn, args) =>
      run(place, callee, code, written, undefined, fn, args, false),
    method(place, callee, code, written, member, object, key, list) {
      const fn = read(member, object, key, callee, true);
      if (/\.(call|apply)$/.test(callee) && typeof object === 'function') {
        const [self, ...args] = list();
        const flat = callee.endsWith('.apply') ? [...(args[0] ?? [])] : args;
        return run(place, callee.replace(/\.(call|apply)$/, ''), code, null, self, object, flat, false);
      }
      return run(place, callee, code, written, object, fn, list(), false);
    },
    on: (place, callee, code, written, self, fn, args) =>
      run(place, callee, code, written, self, fn, args, false),
    chain(place, base, rest) {
      if (base !== null && base !== undefined) return rest(base);
      note(place, 'optional', { value: show(base, 60), truth: false });
      return undefined;
    },
    make: (place, callee, code, written, fn, args) =>
      run(place, callee, code, written, undefined, fn, args, true),
    binary(place, operator, a, b) {
      const record = note(place, 'binary', { operator, a: show(a, 32), b: show(b, 32), hasThrown: true });
      const result = OPERATORS[operator](a, b);
      Object.assign(record, { value: show(result, 60), id: idOf(result), hasThrown: false });
      return result;
    },
    unary(place, operator, a) {
      const record = note(place, 'unary', { operator, a: show(a, 32), hasThrown: true });
      const result = UNARY[operator](a);
      Object.assign(record, { value: show(result, 60), hasThrown: false });
      return result;
    },
    /** The versions of a variable or property. Every call has a map `frame` of those that it read last. */
    versions(frame, line, value) {
      const versions = { latest: { value, line, frame } };
      records.versions.push(versions);
      return versions;
    },
    frameOf(task) {
      if (!frames.has(task)) frames.set(task, new Map());
      return frames.get(task);
    },
    seen(frame, versions, value) {
      frame.set(versions, versions.latest);
      return value;
    },
    store(frame, place, versions, line, usesIt, value) {
      const { latest } = versions;
      const older = frame.get(versions);
      const isStale = usesIt && older !== latest && latest.frame !== frame;
      const [replaced, from] = [show(latest.value, 60), isStale && show(older.value, 60)];
      note(place, 'store', {
        replaced: `${replaced} from line ${latest.line}`,
        stale:
          isStale && replaced !== from ? `${replaced} from line ${latest.line} instead of ${from}` : null,
      });
      versions.latest = { value, line, frame };
      return value;
    },
    update(place, operator, from) {
      const number = Number(from);
      note(place, 'update', {
        a: show(number, 32),
        value: show(operator === '++' ? number + 1 : number - 1),
      });
    },
    compare(place, test, subject) {
      note(place, 'case', { a: show(subject, 30), b: show(test, 30), value: String(subject === test) });
      return test;
    },
    decide(place, test, skipped) {
      const [yes, no] = skipped();
      const missed = (test ? no : yes).map(({ name, object, contents }) => ({
        name,
        object: idOf(object),
        contents: idOf(contents),
      }));
      note(place, 'test', { value: show(test, 60), truth: !!test, missed });
      return test;
    },
    set(place, object, key, given) {
      const name = typeof key === 'symbol' ? key : String(key);
      const slot = (from) => {
        for (let at = Object(from); at; at = Object.getPrototypeOf(at))
          if (Object.hasOwn(at, name)) return Object.getOwnPropertyDescriptor(at, name);
        return undefined;
      };
      const before = slot(object);
      const isProxy = types.isProxy(object);
      object[name] = given;
      changes.push({ name, object: idOf(object) });
      const own = isProxy ? undefined : Object.getOwnPropertyDescriptor(object, name);
      note(place, 'set', {
        key: String(name),
        given: show(given, 30),
        value: own && 'value' in own ? show(own.value, 60) : null,
        effect: isProxy
          ? 'proxy'
          : before && !('value' in before)
            ? before.set
              ? 'setter'
              : 'none'
            : own &&
                'value' in own &&
                (Object.is(own.value, given) || object === process.env || types.isTypedArray(object))
              ? 'stored'
              : 'none',
        shown: show(given, 60),
        isEnvironment: object === process.env,
        id: idOf(given),
      });
      return given;
    },
    remove(place, object, key) {
      const result = delete object[key];
      note(place, 'delete', { key: String(key), isGone: !Object.hasOwn(object, key) });
      return result;
    },
    wait(place, promise) {
      const record = note(place, 'await', { value: null, state: 'open' });
      Promise.resolve(promise).then(
        (result) => Object.assign(record, { value: show(result, 60), state: 'gave', id: idOf(result) }),
        () => (record.state = 'rejected'),
      );
      return promise;
    },
    *items(place, from, name) {
      let position = 0;
      const before = sizeOf(from);
      const start = changes.length;
      for (const item of from) {
        note(place, 'item', {
          value: show(item, 60),
          id: idOf(item),
          objects: [idOf(from)],
          position: position++,
        });
        yield item;
      }
      if (before >= 0) walked(name, position, before, sizeOf(from));
      note(place, 'end', {
        objects: [idOf(from)],
        count: position,
        made: changesSince(start).map((one) => JSON.parse(one)),
      });
    },
  };
};

/** Called by the package `other` for each change that it makes. */
globalThis.__changed = (object, key, value) => {
  const maker = calls.at(-1);
  reports[maker.file].changes.push({
    key: String(key),
    value: show(value, 60),
    maker: maker.code,
    // Every call that gave the package a way to the object.
    ways: calls.filter(({ got }) => got.some((part) => reaches(part, object))).map(({ code }) => code),
  });
};

const OPERATORS = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '**': (a, b) => a ** b,
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
  '==': (a, b) => a == b,
  '!=': (a, b) => a != b,
  '===': (a, b) => a === b,
  '!==': (a, b) => a !== b,
  in: (a, b) => a in b,
  instanceof: (a, b) => a instanceof b,
};
const UNARY = {
  '!': (a) => !a,
  '-': (a) => -a,
  '+': (a) => +a,
  typeof: (a) => typeof a,
  void: () => undefined,
};

process.on('exit', () => {
  for (const report of Object.values(reports))
    report.versions = report.versions.map(({ latest }) => ({
      value: show(latest.value, 60),
      line: latest.line,
    }));
});
process.on('exit', () => writeFileSync('sentences.json', JSON.stringify(reports)));
