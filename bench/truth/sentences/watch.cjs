// The functions that programs call after `instrument.mjs` has rewritten them. They do what the program does and note it.
// This file is not in strict mode, because the programs are not either: failed assignments stay silent.
const assert = require('node:assert');
const { isDeepStrictEqual, types } = require('node:util');
const reference = require('../reference.mjs');

const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';
const shorten = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/** The calls of the package `other` so far. */
const calls = [];
const running = [];

const isDate = (value) => types.isDate(value) && !Number.isNaN(value.getTime());
const LOCAL = /^(get(?!UTC|Time$)|to(?!ISO|JSON|UTC|Prim))/;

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
  const isOther = !isIn(wanted) && isIn(other) && result !== true;
  return isOther ? [wanted, other].map((one) => reference.show(one)) : null;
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
      list.map((one) => ({
        shown: reference.show(one, 40),
        own: count(list, one),
        other: count(other, one),
      }));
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
  'clear',
]);
/** A function that these get is an element and no callback. */
const TAKES_VALUES = new Set(['push', 'unshift', 'fill', 'includes', 'indexOf', 'lastIndexOf', 'concat']);
const BYTES_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const sizeOf = (object) => (Array.isArray(object) || types.isTypedArray(object) ? object.length : -1);

/**
 * Watches one run of a program. With `turn`, some decisions go the other way, and only it wants to know what is
 * changed then: the texts of values, which take most of the time, stay empty.
 */
exports.watch = (turn = null) => {
  const records = { at: {}, changes: [], versions: [], walks: [], uses: [], made: {} };
  const show = turn ? () => '' : reference.show;
  let time = 0;
  let slots = 0;
  /** The same objects have the same numbers in every run up to the decision that goes the other way. */
  let ids = 0;
  const known = new WeakMap();
  const idOf = (value) => {
    if (!isObject(value)) return 0;
    if (!known.has(value)) known.set(value, ++ids);
    return known.get(value);
  };
  /** The calls that run now, with the place in the function that made them and what they were given. */
  const stack = [];
  const within = (frame, place, act, args = [], written = null) => {
    stack.push({ frame, place, args, written });
    try {
      return act();
    } finally {
      stack.pop();
    }
  };
  const note = (frame, place, what, record) => {
    (records.at[`${place} ${what}`] ??= []).push(record);
    return Object.assign(record, { frame: frame.id, time: ++time });
  };
  /** Everything that was changed, so that a loop can tell what happened in its rounds. */
  const changes = [];
  /** How the functions that led to some code call an object: the name, and the number of the call of the function. */
  const namesOf = (id) =>
    stack.flatMap(({ frame, args, written }) =>
      args.flatMap((arg, i) =>
        written?.[i]?.name && idOf(arg) === id ? [{ name: written[i].name, frame: frame.id }] : [],
      ),
    );
  const changed = (frame, place, change) => {
    if (change.contents) change.names = namesOf(change.contents);
    changes.push(change);
    turn?.changed(frame, place, change);
  };
  /** What each variable and property holds, with the place that stored it: by the number of the variable or object. */
  const held = new Map();
  const store = (owner, name, value, place) => {
    if (!held.has(owner)) held.set(owner, new Map());
    const all = held.get(owner);
    const before = all.get(name);
    all.set(name, { value, place });
    return before ? { value: show(before.value, 60), place: before.place } : null;
  };
  /** Which way a decision goes. */
  const outcome = (frame, place, isTrue) => (turn ? turn.outcome(frame, place, isTrue) : isTrue);
  const decided = (frame, place, test) => {
    const isTrue = outcome(frame, place, !!test);
    return isTrue === !!test ? test : isTrue;
  };

  /** How an array was gone over, and how long it was before and after that. */
  const walked = (name, count, before, after) => void records.walks.push({ name, count, before, after });

  /** Calls a function with a note of its arguments, its result and what its callbacks got. */
  function run(frame, place, callee, code, written, self, fn, args, isNew) {
    // Such a call never starts.
    if (typeof fn !== 'function') throw new TypeError(`${callee} is not a function`);
    const record = note(frame, place, isNew ? 'new' : 'call', {
      args: args.map((arg, i) => written?.[i]?.code ?? show(arg, 28)),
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
      compared:
        !turn && /^assert\.(strict\.)?deep/.test(callee)
          ? comparedLists(...args, callee === 'assert.deepEqual')
          : null,
    });
    const before = sizeOf(self);
    const method = callee.split('.').at(-1);
    const [, holder = null] = /(\w+)\??\.\w+$/.exec(callee) ?? [];
    const isEntry = types.isMap(self) && fn === Map.prototype.set;
    if (isEntry) {
      const [key, value] = args;
      const replaced = store(self, key, value, place);
      record.entry = { key: show(key, 30), value: show(value, 60), replaced };
    } else if (types.isMap(self) && MUTATORS.has(method)) held.delete(self);
    if (MUTATORS.has(method) && isObject(self)) {
      changed(frame, place, { name: holder, contents: idOf(self) });
      // The elements can be at other places then.
      held.delete(idOf(self));
    }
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
    const got = args.concat(self === undefined ? [] : [self]);
    if (isOther)
      calls.push({ code: record.code, got, changed: (...change) => madeByOther(frame, place, ...change) });
    const depth = running.push(record) - 1;
    try {
      const act = () => (isNew ? Reflect.construct(fn, given) : Reflect.apply(fn, self, given));
      const result = within(frame, place, act, args, written);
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
      running.length = depth;
    }
  }

  const read = (frame, place, object, key, text, isCalled = false) => {
    const isKeyObject = isObject(key);
    const shownKey = show(key, 30);
    const name = typeof key === 'symbol' ? key : String(key);
    if (object === undefined || object === null) turn?.stopped(frame, place);
    const result = within(frame, place, () => object[name]);
    const base = Object(object);
    const isPlain = isObject(object) && !types.isProxy(object);
    note(frame, place, 'get', {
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
      // The recording has no event for the access of a method that the engine brings along.
      isQuiet:
        isCalled &&
        typeof result === 'function' &&
        !Object.hasOwn(base, name) &&
        /\[native code\]/.test(Function.prototype.toString.call(result)),
      size: sizeOf(object),
      kind: types.isPromise(object)
        ? 'promise'
        : object === process.env
          ? 'environment'
          : /^(Weak)?(Map|Set)$/.test(Object.prototype.toString.call(object).slice(8, -1))
            ? Object.prototype.toString.call(object).slice(8, -1)
            : 'other',
      className: isPlain ? object.constructor?.name : null,
      hasEntry:
        isPlain &&
        object !== Reflect &&
        !types.isWeakMap(object) &&
        typeof object.has === 'function' &&
        object.has(name),
      names:
        isPlain && object !== process.env
          ? [
              ...Object.getOwnPropertyNames(object),
              ...Object.getOwnPropertySymbols(object).map(reference.symbolText),
            ]
          : [],
    });
    return result;
  };

  /** Called for each change that a call of the package `other` makes. */
  const madeByOther = (frame, place, object, key, value) => {
    const maker = calls.at(-1);
    changed(frame, place, { name: String(key), object: idOf(object) });
    held.get(idOf(object))?.delete(String(key));
    if (turn) return;
    records.changes.push({
      key: String(key),
      value: show(value, 60),
      maker: maker.code,
      // Every call that gave the package a way to the object.
      ways: calls.filter(({ got }) => got.some((part) => reaches(part, object))).map(({ code }) => code),
    });
  };

  /** Number of a task → the versions that it read last. */
  const tasks = new Map();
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

  /** `this` is the running call of a function. */
  const steps = {
    value(place, what, result) {
      note(this, place, what, { value: show(result, 60), truth: !!result, id: idOf(result) });
      return result;
    },
    made(place, object) {
      const id = idOf(object);
      records.made[id] = { frame: this.id, time: ++time, keys: Object.keys(object) };
      for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(object)))
        store(id, name, value, place);
      return object;
    },
    /** A number for a variable, which has got its first value. */
    slot(place, value) {
      store(--slots, '', value, place);
      return slots;
    },
    use(name, slot) {
      records.uses.push({ name, slot, frame: this.id, time: ++time });
    },
    first: (value) => value,
    changed(place, name, slot, value) {
      changed(this, place, { name, slot });
      const replaced = store(slot, '', value, place);
      for (const what of ['assign', 'binary', 'update'])
        Object.assign(records.at[`${place} ${what}`]?.at(-1) ?? {}, { replaced });
    },
    decide(place, test) {
      note(this, place, 'test', { value: show(test, 60), truth: !!test, way: !!test, id: idOf(test) });
      return decided(this, place, test);
    },
    logical(place, operator, left, right) {
      const way = { '&&': !!left, '||': !left, '??': left === null || left === undefined }[operator];
      const record = { value: show(left, 60), truth: !!left, way, id: idOf(left) };
      note(this, place, 'logical', record);
      if (!outcome(this, place, way)) return left;
      const result = right();
      record.result = show(result, 60);
      return result;
    },
    loop: () => changes.length,
    round(place, start, test) {
      const made = test ? null : changesSince(start).map((one) => JSON.parse(one));
      note(this, place, 'test', { value: show(test, 60), truth: !!test, way: !!test, made });
      return decided(this, place, test);
    },
    get(place, object, key, text, isCalled) {
      return read(this, place, object, key, text, isCalled);
    },
    parameters(passed, list) {
      for (const [place, name, position, isRest, hasDefault, now] of list) {
        const got = passed && !isRest ? passed[position] : now;
        note(this, name, 'assign', { value: show(now, 60), id: idOf(now) });
        note(this, place, 'parameter', {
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
    call(place, callee, code, written, fn, args) {
      return run(this, place, callee, code, written, undefined, fn, args, false);
    },
    method(place, callee, code, written, member, object, key, list) {
      const fn = read(this, member, object, key, callee, true);
      if (/\.(call|apply)$/.test(callee) && typeof object === 'function') {
        const [self, ...args] = list();
        const flat = callee.endsWith('.apply') ? [...(args[0] ?? [])] : args;
        const own = callee.replace(/\.(call|apply)$/, '');
        return run(this, place, own, code, null, self, object, flat, false);
      }
      return run(this, place, callee, code, written, object, fn, list(), false);
    },
    on(place, callee, code, written, self, fn, args) {
      return run(this, place, callee, code, written, self, fn, args, false);
    },
    chain(place, base, rest) {
      if (base !== null && base !== undefined) return rest(base);
      note(this, place, 'optional', { value: show(base, 60), truth: false });
      return undefined;
    },
    /** Around `super(…)`, which only its constructor can call. */
    before(code, args) {
      running.push({ code: shorten(code.replace(/\s+/g, ' '), 40) });
      return args;
    },
    after() {
      running.pop();
    },
    make(place, callee, code, written, fn, args) {
      return run(this, place, callee, code, written, undefined, fn, args, true);
    },
    binary(place, operator, a, b) {
      const shown = { a: show(a, 32), b: show(b, 32) };
      const record = note(this, place, 'binary', { operator, ...shown, hasThrown: true });
      const result = OPERATORS[operator](a, b);
      Object.assign(record, { value: show(result, 60), id: idOf(result), hasThrown: false });
      return result;
    },
    unary(place, operator, a) {
      const record = note(this, place, 'unary', { operator, a: show(a, 32), hasThrown: true });
      const result = UNARY[operator](a);
      Object.assign(record, { value: show(result, 60), hasThrown: false });
      return result;
    },
    /**
     * The versions of a variable or property. Every call has a map `seen` of those that it read last. `name` is that
     * of the variable, and null for a property.
     */
    versions(seen, line, value, name) {
      const versions = { latest: { value, line, seen }, name, slot: --slots };
      records.versions.push(versions);
      return versions;
    },
    frameOf(task) {
      if (!tasks.has(task)) tasks.set(task, new Map());
      return tasks.get(task);
    },
    seen(seen, versions, value) {
      seen.set(versions, versions.latest);
      if (versions.name) this.use(versions.name, versions.slot);
      return value;
    },
    store(seen, place, versions, line, usesIt, value) {
      const { latest, name, slot } = versions;
      const older = seen.get(versions);
      const isStale = usesIt && older !== latest && latest.seen !== seen;
      const [replaced, from] = [show(latest.value, 60), isStale && show(older.value, 60)];
      note(this, place, 'store', {
        replaced: `${replaced} from line ${latest.line}`,
        stale:
          isStale && replaced !== from ? `${replaced} from line ${latest.line} instead of ${from}` : null,
      });
      versions.latest = { value, line, seen };
      if (name) changed(this, place, { name, slot });
      return value;
    },
    update(place, operator, from) {
      const number = Number(from);
      if (typeof from !== 'number')
        note(this, place, 'converted', { a: show(from, 32), value: show(number) });
      const result = operator === '++' ? number + 1 : number - 1;
      note(this, place, 'update', { a: show(from, 32), value: show(result) });
      return result;
    },
    compare(place, test, subject) {
      const way = subject === test;
      note(this, place, 'case', { a: show(subject, 30), b: show(test, 30), value: String(way), way });
      if (outcome(this, place, way) === way) return test;
      return way ? Symbol('none') : subject;
    },
    set(place, text, object, key, given) {
      const name = typeof key === 'symbol' ? key : String(key);
      const slot = (from) => {
        for (let at = Object(from); at; at = Object.getPrototypeOf(at))
          if (Object.hasOwn(at, name)) return Object.getOwnPropertyDescriptor(at, name);
        return undefined;
      };
      const before = slot(object);
      const isProxy = types.isProxy(object);
      within(this, place, () => {
        object[name] = given;
      });
      changed(this, place, { name: String(name), object: idOf(object) });
      const [, holder] = /(\w+)\[[^\]]*\]$/.exec(text) ?? [];
      if (holder) changed(this, place, { name: holder, contents: idOf(object) });
      const own = isProxy ? undefined : Object.getOwnPropertyDescriptor(object, name);
      note(this, place, 'set', {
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
        text,
        object: idOf(object),
        id: idOf(given),
        replaced: store(idOf(object), String(name), given, place),
      });
      return given;
    },
    remove(place, object, key) {
      const result = delete object[key];
      changed(this, place, { name: String(key), object: idOf(object) });
      held.get(idOf(object))?.delete(String(key));
      note(this, place, 'delete', { key: String(key), isGone: !Object.hasOwn(object, key) });
      return result;
    },
    wait(place, promise) {
      const record = note(this, place, 'await', { value: null, state: 'open' });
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
        const objects = [idOf(from)];
        note(this, place, 'item', { value: show(item, 60), id: idOf(item), objects, position: position++ });
        yield item;
      }
      if (before >= 0) walked(name, position, before, sizeOf(from));
      note(this, place, 'end', {
        objects: [idOf(from)],
        count: position,
        made: changesSince(start).map((one) => JSON.parse(one)),
      });
    },
  };

  let frames = 0;
  return {
    records,
    /** Begins a call of a function. */
    enter() {
      const from = stack.at(-1) ?? null;
      const frame = Object.assign(Object.create(steps), { id: ++frames });
      turn?.entered(frame, from);
      return frame;
    },
  };
};

globalThis.__changed = (...change) => calls.at(-1).changed(...change);
exports.forget = () => void (calls.length = 0);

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
