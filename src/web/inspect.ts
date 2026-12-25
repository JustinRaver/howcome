import { eachEntry, isArray } from '../runtime/safe.js';
import { isProxy, targetOf } from './proxies.js';
import { promiseState } from './promises.js';
import { stackOf } from './stack.js';
import { types } from './types.js';

/*
 * Writes values as Node does. The rules and the numbers in them are those of `lib/internal/util/inspect.js`
 * (Copyright Node.js contributors, MIT license), without colours, `showHidden` and the options that go with them.
 *
 * The program may have replaced methods of the language, so all of them are taken before it starts.
 */

const { getOwnPropertyDescriptor, getOwnPropertyNames, getOwnPropertySymbols } = Object;
const { getPrototypeOf, hasOwn, is, keys: keysOf } = Object;
const { apply } = Reflect;
const { isNaN: isNotANumber } = Number;
const { floor, max, min, round, sqrt } = Math;
const { stringify } = JSON;
const { toPrimitive, toStringTag } = Symbol;
const toNumber = Number;
const toInteger = parseInt;
const toFloat = parseFloat;
const textOf = String;
const customInspect = Symbol.for('nodejs.util.inspect.custom');

type Method<T, A extends unknown[], R> = (self: T, ...args: A) => R;
const free = <T, A extends unknown[], R>(method: (this: T, ...args: A) => R): Method<T, A, R> =>
  Function.prototype.call.bind(method) as Method<T, A, R>;

const { prototype: strings } = String;
const slice = free<string, [number, number?], string>(strings.slice);
const includes = free<string, [string], boolean>(strings.includes);
const indexOf = free<string, [string, number?], number>(strings.indexOf);
const lastIndexOf = free<string, [string], number>(strings.lastIndexOf);
const startsWith = free<string, [string], boolean>(strings.startsWith);
const endsWith = free<string, [string], boolean>(strings.endsWith);
const repeat = free<string, [number], string>(strings.repeat);
const padStart = free<string, [number], string>(strings.padStart);
const padEnd = free<string, [number], string>(strings.padEnd);
const charCodeAt = free<string, [number], number>(strings.charCodeAt);
const codePointAt = free<string, [number], number | undefined>(strings.codePointAt);
const normalize = free<string, [string], string>(strings.normalize);
const test = free<RegExp, [string], boolean>(RegExp.prototype.test);
const match = free<RegExp, [string], RegExpExecArray | null>(RegExp.prototype.exec);
const symbolText = free<symbol, [], string>(Symbol.prototype.toString);
const functionText = free<unknown, [], string>(Function.prototype.toString as (this: unknown) => string);
const regExpText = free<RegExp, [], string>(RegExp.prototype.toString);
const dateText = free<Date, [], string>(Date.prototype.toString);
const isoText = free<Date, [], string>(Date.prototype.toISOString);
const timeOf = free<Date, [], number>(Date.prototype.getTime);
const isEnumerable = free<object, [PropertyKey], boolean>(Object.prototype.propertyIsEnumerable);
const nameOfTag = free<unknown, [], string>(Object.prototype.toString);
const errorText = free<Error, [], string>(Error.prototype.toString);

function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let at = indexOf(text, separator); at >= 0; at = indexOf(text, separator, from)) {
    parts[parts.length] = slice(text, from, at);
    from = at + separator.length;
  }
  parts[parts.length] = slice(text, from);
  return parts;
}

function join(parts: readonly string[], separator: string): string {
  let text = '';
  for (let i = 0; i < parts.length; i++) text += i === 0 ? parts[i]! : separator + parts[i]!;
  return text;
}

const replaceAll = (text: string, what: string, by: string): string => join(split(text, what), by);

function without<T>(list: T[], removed: (item: T) => boolean): T[] {
  const kept: T[] = [];
  for (let i = 0; i < list.length; i++) if (!removed(list[i]!)) kept[kept.length] = list[i]!;
  return kept;
}

function has<T>(list: readonly T[], item: T): boolean {
  for (let i = 0; i < list.length; i++) if (list[i] === item) return true;
  return false;
}

export interface InspectOptions {
  /** Levels of nested objects that are written; null for all. */
  depth?: number | null;
  breakLength?: number;
  /** Levels of nested objects that can stand on one line. */
  compact?: number | boolean;
  maxArrayLength?: number | null;
  maxStringLength?: number | null;
  customInspect?: boolean;
  getters?: boolean;
}

interface Context extends Required<InspectOptions> {
  depth: number;
  compact: number;
  maxArrayLength: number;
  maxStringLength: number;
  indentation: number;
  /** Depth of the innermost object that was written last. */
  current: number;
  seen: object[];
  /** Objects that contain themselves; their numbers are the positions, from 1. */
  circular: object[];
}

const DEFAULTS = {
  depth: 2,
  breakLength: 80,
  compact: 3,
  maxArrayLength: 100,
  maxStringLength: 10_000,
  customInspect: true,
  getters: false,
};
/** Shorter texts are never broken into lines. */
const LEAST_LINE = 16;

export function inspect(value: unknown, options: InspectOptions = {}): string {
  const all = { ...DEFAULTS, ...options };
  const { compact } = all;
  const context: Context = {
    ...all,
    depth: all.depth ?? Infinity,
    compact: typeof compact === 'number' ? compact : compact ? DEFAULTS.compact : 0,
    maxArrayLength: max(0, all.maxArrayLength ?? Infinity),
    maxStringLength: all.maxStringLength ?? Infinity,
    indentation: 0,
    current: 0,
    seen: [],
    circular: [],
  };
  return written(context, value, 0);
}

/** What is known about an object before its properties are written. */
interface Shape {
  /** Stands in front of the braces, or alone when there is nothing inside. */
  base: string;
  open: string;
  close: string;
  keys: PropertyKey[];
  isList: boolean;
  /** Without properties the base is the whole text. */
  isWhole: boolean;
  content: (() => string[]) | null;
}

type Properties = Record<PropertyKey, unknown>;

function written(c: Context, value: unknown, level: number): string {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null)
    return primitive(c, value);
  let object: object = value;
  let proxies = 0;
  while (isProxy(object)) {
    object = targetOf(object)!;
    proxies++;
  }
  let text = c.customInspect ? customText(c, value, object, level) : null;
  if (text !== null) return text;
  if (has(c.seen, object)) {
    let number = 0;
    while (number < c.circular.length && c.circular[number] !== object) number++;
    c.circular[number] = object;
    return `[Circular *${number + 1}]`;
  }
  text = raw(c, object, level);
  return `${repeat('Proxy(', proxies)}${text}${repeat(')', proxies)}`;
}

/** The text of an object that has a function for this; null for others. */
function customText(c: Context, value: object, object: object, level: number): string | null {
  const custom = (object as Properties)[customInspect];
  if (typeof custom !== 'function') return null;
  const constructor = getOwnPropertyDescriptor(object, 'constructor')?.value as
    { prototype?: unknown } | undefined;
  if (constructor?.prototype === object) return null;
  const { depth, breakLength, compact, maxArrayLength, maxStringLength, getters } = c;
  const options = {
    depth,
    breakLength,
    compact,
    maxArrayLength,
    maxStringLength,
    getters,
    customInspect: true,
  };
  const result: unknown = apply(custom, value, [c.depth - level, { ...options, stylize: textOf }, inspect]);
  if (result === value) return null;
  if (typeof result !== 'string') return written(c, result, level);
  return replaceAll(result, '\n', `\n${repeat(' ', c.indentation)}`);
}

function raw(c: Context, value: object, level: number): string {
  const { base, open, close, keys, isList, isWhole, content } = shapeOf(c, value, level);
  if (isWhole && keys.length === 0) return base;
  if (level > c.depth) {
    if (types.isRegExp(value)) return base;
    const constructor = constructorName(value, c, level);
    const name = slice(prefix(constructor, tagOf(value), 'Object'), 0, -1);
    return constructor === null ? name : `[${name}]`;
  }
  c.seen[c.seen.length] = value;
  c.current = level + 1;
  const output = content ? content() : [];
  for (let i = 0; i < keys.length; i++)
    output[output.length] = property(c, value, level + 1, keys[i]!, false);
  c.seen.length--;
  let start = base;
  for (let i = 0; i < c.circular.length; i++)
    if (c.circular[i] === value) start = `<ref *${i + 1}>${base && ` ${base}`}`;
  return laidOut(c, output, start, open, close, isList, level + 1, value);
}

const nothing = (): string[] => [];

function shapeOf(c: Context, value: object, level: number): Shape {
  const constructor = constructorName(value, c, level);
  const tag = tagOf(value);
  const inside = level + 1;
  const shape = (open: string, content: () => string[], more: Partial<Shape> = {}): Shape => {
    const keys = more.keys ?? enumerableKeys(value);
    return { base: '', open, close: '}', keys, isList: false, isWhole: false, content, ...more };
  };
  const whole = (base: string, more: Partial<Shape> = {}): Shape =>
    shape('{', nothing, { base, isWhole: true, ...more });
  const list = (fallback: string, size: number, content: () => string[]): Shape => {
    const isPlain = constructor === 'Array' && tag === '' && fallback === 'Array';
    const open = `${isPlain ? '' : prefix(constructor, tag, fallback, `(${size})`)}[`;
    const keys = namedKeys(value);
    const isEmpty = size === 0 && keys.length === 0;
    return shape(open, content, {
      base: isEmpty ? `${open}]` : '',
      isWhole: isEmpty,
      close: ']',
      keys,
      isList: true,
    });
  };
  const collection = (fallback: string, size: number, content: () => string[]): Shape =>
    braced(prefix(constructor, tag, fallback, `(${size})`), size === 0, content);
  const named = (fallback: string, content: () => string[]): Shape =>
    shape(`${prefix(constructor, tag, fallback)}{`, content);

  if (isArray(value)) return list('Array', value.length, () => elements(c, value, inside));
  if (types.isSet(value))
    return collection('Set', sizeOf(value, false), () => entries(c, value, false, inside));
  if (types.isMap(value))
    return collection('Map', sizeOf(value, true), () => entries(c, value, true, inside));
  if (types.isTypedArray(value))
    return list(slice(nameOfTag(value), 8, -1), value.length, () => numbers(c, value as ArrayLike<number>));
  if (typeof value === 'function') return whole(functionBase(c, value, constructor, tag));
  if (constructor === 'Object') {
    if (types.isArgumentsObject(value)) return braced('[Arguments] ', true, nothing);
    return braced(tag === '' ? '' : prefix(constructor, tag, 'Object'), true, nothing);
  }
  if (types.isRegExp(value)) return whole(withClass(regExpText(value), 'RegExp'));
  if (types.isDate(value))
    return whole(withClass(isNotANumber(timeOf(value)) ? dateText(value) : isoText(value), 'Date'));
  if (types.isNativeError(value) || isInstance(value, Error)) {
    const keys = enumerableKeys(value);
    const { text, shown } = errorBase(c, value, constructor, tag, keys);
    return whole(text, { keys: shown });
  }
  if (types.isArrayBuffer(value)) return named('ArrayBuffer', () => bytes(c, value));
  if (types.isDataView(value))
    return named('DataView', () => [
      `[byteLength]: ${value.byteLength}`,
      `[byteOffset]: ${value.byteOffset}`,
      `[buffer]: ${indented(c, 2, () => written(c, value.buffer, inside))}`,
    ]);
  if (types.isPromise(value)) return named('Promise', () => promise(c, value, inside));
  if (types.isWeakSet(value)) return named('WeakSet', () => ['<items unknown>']);
  if (types.isWeakMap(value)) return named('WeakMap', () => ['<items unknown>']);
  if (types.isModuleNamespaceObject(value)) return named('Module', nothing);
  const boxed = boxedValue(value);
  if (boxed) return boxedShape(boxed);
  return braced(prefix(constructor, tag, 'Object'), true, nothing);

  function braced(start: string, hasNothing: boolean, content: () => string[]): Shape {
    const keys = enumerableKeys(value);
    const isWhole = hasNothing && keys.length === 0;
    return shape(`${start}{`, content, { base: isWhole ? `${start}{}` : '', isWhole, keys });
  }
  function withClass(text: string, name: string): string {
    const start = prefix(constructor, tag, name);
    return start === `${name} ` ? text : start + text;
  }
  function boxedShape({ type, inner }: { type: string; inner: unknown }): Shape {
    const own = type === constructor ? '' : ` (${constructor ?? 'null prototype'})`;
    const end = tag !== '' && tag !== constructor ? ` [${tag}]` : '';
    const keys = enumerableKeys(value);
    const shown = type === 'String' ? keysAfter(keys, (inner as string).length) : keys;
    return whole(`[${type}${own}: ${primitive(c, inner)}]${end}`, { keys: shown });
  }
}

/** Leaves out the positions that an array, or an object around a text, starts with. */
function keysAfter(keys: PropertyKey[], count: number): PropertyKey[] {
  const rest: PropertyKey[] = [];
  for (let i = count; i < keys.length; i++) rest[rest.length] = keys[i]!;
  return rest;
}

const INDEX = /^(0|[1-9][0-9]*)$/;
const isIndex = (key: PropertyKey): boolean =>
  typeof key === 'string' && test(INDEX, key) && toNumber(key) < 2 ** 32 - 1;

/** All keys of a list that are no positions. Positions come first. */
function namedKeys(value: object): PropertyKey[] {
  const keys = enumerableKeys(value);
  let first = keys.length;
  while (first > 0 && !isIndex(keys[first - 1]!)) first--;
  return keysAfter(keys, first);
}

function enumerableKeys(value: object): PropertyKey[] {
  const keys: PropertyKey[] = keysOf(value);
  const symbols = getOwnPropertySymbols(value);
  for (let i = 0; i < symbols.length; i++)
    if (isEnumerable(value, symbols[i]!)) keys[keys.length] = symbols[i]!;
  return keys;
}

function isInstance(value: unknown, constructor: unknown): boolean {
  try {
    return value instanceof (constructor as new () => object);
  } catch {
    return false;
  }
}

/** The name of the class of an object; null when it has no prototype. */
function constructorName(value: object, c: Context, level: number): string | null {
  for (let at: object | null = value; at !== null; at = getPrototypeOf(at) as object | null) {
    const constructor: unknown = getOwnPropertyDescriptor(at, 'constructor')?.value;
    if (typeof constructor === 'function' && constructor.name !== '' && isInstance(value, constructor))
      return textOf(constructor.name);
  }
  const first = getPrototypeOf(value) as object | null;
  if (first === null) return null;
  if (level > c.depth) return 'Object <Complex prototype>';
  const above = constructorName(first, c, level + 1);
  const { breakLength } = c;
  return `Object <${above ?? inspect(first, { customInspect: false, depth: -1, breakLength })}>`;
}

function tagOf(value: object): string {
  let tag: unknown;
  try {
    tag = (value as Properties)[toStringTag];
  } catch {
    return '';
  }
  return typeof tag === 'string' && !isEnumerable(value, toStringTag) ? tag : '';
}

function prefix(constructor: string | null, tag: string, fallback: string, size = ''): string {
  if (constructor === null)
    return `[${fallback}${size}: null prototype] ${tag !== '' && tag !== fallback ? `[${tag}] ` : ''}`;
  if (tag === '') return `${constructor}${size} `;
  const dot = lastIndexOf(tag, '.');
  const isSame = constructor === (dot >= 1 ? slice(tag, dot + 1) : tag);
  return isSame ? `${tag}${size} ` : `${constructor}${size} [${tag}] `;
}

function functionBase(c: Context, value: Function, constructor: string | null, tag: string): string {
  if (isClass(functionText(value))) {
    const { name } = value;
    let base = `class ${(hasOwn(value, 'name') && name) || '(anonymous)'}`;
    if (constructor !== 'Function' && constructor !== null) base += ` [${constructor}]`;
    if (tag !== '' && constructor !== tag) base += ` [${tag}]`;
    if (constructor === null) return `[${base} extends [null prototype]]`;
    const above = (getPrototypeOf(value) as { name?: string }).name;
    return above ? `[${base} extends ${above}]` : `[${base}]`;
  }
  const kind = slice(nameOfTag(value), 8, -1);
  const type = test(/^(Async)?(Generator)?Function$/, kind) ? kind : 'Function';
  const name: unknown = value.name;
  const called = name === '' ? ' (anonymous)' : `: ${typeof name === 'string' ? name : written(c, name, 0)}`;
  let base = `[${type}${constructor === null ? ' (null prototype)' : ''}${called}]`;
  if (constructor !== type && constructor !== null) base += ` ${constructor}`;
  if (tag !== '' && constructor !== tag) base += ` [${tag}]`;
  return base;
}

/** As in Node, a function without parentheses whose name starts with `class` counts as well. */
function isClass(text: string): boolean {
  if (!startsWith(text, 'class') || !endsWith(text, '}')) return false;
  const head = slice(text, 5, -1);
  const brace = indexOf(head, '{');
  return (
    brace >= 0 && (!includes(slice(head, 0, brace), '(') || test(/^(\s+[^(]*?)\s*{/, withoutComments(head)))
  );
}

function withoutComments(code: string): string {
  let text = '';
  let last = 0;
  for (let at = indexOf(code, '/'); at >= 0; at = indexOf(code, '/', at + 1)) {
    const isBlock = code[at + 1] === '*';
    if (!isBlock && code[at + 1] !== '/') continue;
    const end = indexOf(code, isBlock ? '*/' : '\n', at + 2);
    if (end < 0) break;
    text += slice(code, last, at);
    last = end + (isBlock ? 2 : 1);
    at = last - 1;
  }
  return text + slice(code, last);
}

type Boxed = 'Number' | 'String' | 'Boolean' | 'BigInt' | 'Symbol';
const UNBOX: Record<Boxed, (value: unknown) => unknown> = {
  Number: free<unknown, [], unknown>(Number.prototype.valueOf as (this: unknown) => unknown),
  String: free<unknown, [], unknown>(String.prototype.valueOf as (this: unknown) => unknown),
  Boolean: free<unknown, [], unknown>(Boolean.prototype.valueOf as (this: unknown) => unknown),
  BigInt: free<unknown, [], unknown>(BigInt.prototype.valueOf as (this: unknown) => unknown),
  Symbol: free<unknown, [], unknown>(Symbol.prototype.valueOf as (this: unknown) => unknown),
};

/** The value in an object that `Object(5)` and the like make. */
function boxedValue(value: object): { type: Boxed; inner: unknown } | null {
  const type = slice(nameOfTag(value), 8, -1) as Boxed;
  if (!hasOwn(UNBOX, type)) return null;
  try {
    return { type, inner: UNBOX[type](value) };
  } catch {
    return null;
  }
}

// Contents

function indented<T>(c: Context, by: number, write: () => T): T {
  c.indentation += by;
  const text = write();
  c.indentation -= by;
  return text;
}

const remaining = (count: number, what = 'more item'): string =>
  `... ${count} ${what}${count > 1 ? 's' : ''}`;

function elements(c: Context, value: ArrayLike<unknown> & object, level: number): string[] {
  const { length } = value;
  const output: string[] = [];
  let keys: string[] | null = null;
  let next = 0;
  let index = 0;
  while (index < length && output.length < c.maxArrayLength) {
    if (hasOwn(value, index)) output[output.length] = property(c, value, level, textOf(index++), true);
    else {
      keys ??= keysOf(value);
      while (next < keys.length && isIndex(keys[next]!) && toNumber(keys[next]) < index) next++;
      const end = next < keys.length && isIndex(keys[next]!) ? toNumber(keys[next]) : length;
      output[output.length] = `<${end - index} empty item${end - index > 1 ? 's' : ''}>`;
      index = end;
    }
  }
  if (index < length) output[output.length] = remaining(length - index);
  return output;
}

function numbers(c: Context, value: ArrayLike<unknown>): string[] {
  const output: string[] = [];
  const shown = min(c.maxArrayLength, value.length);
  for (let i = 0; i < shown; i++) output[i] = primitive(c, value[i]);
  if (value.length > shown) output[shown] = remaining(value.length - shown);
  return output;
}

const sizeOf = (value: object, isMap: boolean): number =>
  apply(isMap ? mapSize : setSize, value, []) as number;
const mapSize = getOwnPropertyDescriptor(Map.prototype, 'size')!.get!;
const setSize = getOwnPropertyDescriptor(Set.prototype, 'size')!.get!;

function entries(c: Context, value: object, isMap: boolean, level: number): string[] {
  const output: string[] = [];
  indented(c, 2, () =>
    eachEntry(value, isMap, c.maxArrayLength, (key, item) => {
      const text = written(c, key, level);
      output[output.length] = isMap ? `${text} => ${written(c, item, level)}` : text;
    }),
  );
  const rest = sizeOf(value, isMap) - output.length;
  if (rest > 0) output[output.length] = remaining(rest);
  return output;
}

function bytes(c: Context, value: ArrayBuffer): string[] {
  let content: Uint8Array;
  try {
    content = new Uint8Array(value);
  } catch {
    return ['(detached)', '[byteLength]: 0'];
  }
  const output: string[] = [];
  const shown = min(c.maxArrayLength, content.length);
  for (let i = 0; i < shown; i++) output[i] = hex(content[i]!, 2);
  const rest = content.length - shown;
  const end = rest > 0 ? ` ${remaining(rest, 'more byte')}` : '';
  return [`[Uint8Contents]: <${join(output, ' ')}${end}>`, `[byteLength]: ${content.length}`];
}

const DIGITS = '0123456789abcdef';
function hex(value: number, digits: number): string {
  let text = '';
  for (let rest = value; rest > 0 || text.length < digits; rest = floor(rest / 16))
    text = DIGITS[rest % 16]! + text;
  return text;
}

function promise(c: Context, value: Promise<unknown>, level: number): string[] {
  const state = promiseState(value);
  if (state === null) return ['<pending>'];
  const text = indented(c, 2, () => written(c, state.value, level));
  return [state.isError ? `<rejected> ${text}` : text];
}

const NAME = /^[a-zA-Z_][a-zA-Z_0-9]*$/;

function property(c: Context, object: object, level: number, key: PropertyKey, isElement: boolean): string {
  const found = getOwnPropertyDescriptor(object, key)!;
  const { get, set } = found;
  let text: string;
  if (found.value !== undefined) text = indented(c, 2, () => written(c, found.value, level));
  else if (get) {
    const label = set ? 'Getter/Setter' : 'Getter';
    text = c.getters ? indented(c, 2, () => gotten(c, object, get, label, level)) : `[${label}]`;
  } else text = set ? '[Setter]' : 'undefined';
  if (isElement) return text;
  let name: string;
  if (typeof key === 'symbol') name = escaped(symbolText(key), true);
  else if (key === '__proto__') name = "['__proto__']";
  else name = test(NAME, key as string) ? (key as string) : quoted(key as string);
  return `${found.enumerable ? name : `[${name}]`}: ${text}`;
}

function gotten(c: Context, object: object, get: () => unknown, label: string, level: number): string {
  try {
    const value = apply(get, object, []);
    if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
      return `[${label}: ${primitive(c, value)}]`;
    return `[${label}] ${written(c, value, level)}`;
  } catch (error) {
    return `[${label}: <Inspection threw (${written(c, error, level)})>]`;
  }
}

// Texts and numbers

const numberText = (value: number | bigint): string =>
  typeof value === 'bigint' ? `${value}n` : is(value, -0) ? '-0' : `${value}`;

function primitive(c: Context, value: unknown): string {
  if (typeof value === 'number' || typeof value === 'bigint') return numberText(value);
  if (typeof value === 'symbol') return symbolText(value);
  if (typeof value !== 'string') return `${value as boolean | null | undefined}`;
  const { length } = value;
  const shown = length > c.maxStringLength ? slice(value, 0, c.maxStringLength) : value;
  const end = length > shown.length ? remaining(length - shown.length, 'more character') : '';
  if (shown.length <= LEAST_LINE || shown.length <= c.breakLength - c.indentation - 4)
    return quoted(shown) + end;
  const lines = split(shown, '\n');
  const parts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const isLast = i === lines.length - 1;
    if (!isLast || lines[i] !== '') parts[parts.length] = quoted(isLast ? lines[i]! : `${lines[i]!}\n`);
  }
  return join(parts, ` +\n${repeat(' ', c.indentation + 2)}`) + end;
}

function quoted(text: string): string {
  let quote = "'";
  if (includes(text, "'")) {
    if (!includes(text, '"')) quote = '"';
    else if (!includes(text, '`') && !includes(text, '${')) quote = '`';
  }
  return quote + escaped(text, quote === "'") + quote;
}

const SPECIAL: Record<number, string> = {
  8: '\\b',
  9: '\\t',
  10: '\\n',
  12: '\\f',
  13: '\\r',
  39: "\\'",
  92: '\\\\',
};

function escaped(text: string, isQuoteEscaped: boolean): string {
  let result = '';
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const code = charCodeAt(text, i);
    let by: string;
    if (code >= 0xd800 && code <= 0xdfff) {
      const next = charCodeAt(text, i + 1);
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      by = `\\u${hex(code, 4)}`;
    } else if (code < 32 || code === 92 || (code > 126 && code < 160) || (code === 39 && isQuoteEscaped))
      by = SPECIAL[code] ?? `\\x${upper(hex(code, 2))}`;
    else continue;
    result += slice(text, last, i) + by;
    last = i + 1;
  }
  return last === 0 ? text : result + slice(text, last);
}
const upper = free<string, [], string>(strings.toUpperCase);

// Errors

function propertyOf(object: object, name: string): { value: unknown; throws: boolean } {
  try {
    return { value: (object as Properties)[name], throws: false };
  } catch {
    return { value: undefined, throws: true };
  }
}

function stackText(c: Context, error: object): string {
  const stack = stackOf(error);
  if (!stack) return errorText(error as Error);
  if (typeof stack === 'string') return stack;
  c.seen[c.seen.length] = error;
  const text = indented(c, 4, () => written(c, stack, 0));
  c.seen.length--;
  return `${errorText(error as Error)}\n    ${text}`;
}

function errorBase(
  c: Context,
  error: object,
  constructor: string | null,
  tag: string,
  allKeys: PropertyKey[],
): { text: string; shown: PropertyKey[] } {
  let stack: string;
  try {
    stack = stackText(c, error);
  } catch {
    return { text: nameOfTag(error), shown: allKeys };
  }
  const message = propertyOf(error, 'message');
  const name = propertyOf(error, 'name');
  const isSaid = ({ value, throws }: typeof name): boolean =>
    !throws && (typeof value !== 'string' || includes(stack, value));
  const shown = without(
    allKeys,
    (key) => key === 'stack' || (key === 'message' && isSaid(message)) || (key === 'name' && isSaid(name)),
  );
  const show = (key: string): void =>
    void (hasOwn(error, key) && !has(shown, key) && (shown[shown.length] = key));
  show('cause');
  if (isArray(propertyOf(error, 'errors').value)) show('errors');
  show('error');
  show('suppressed');

  let text = withClassName(stack, constructor, name.value ?? 'Error', tag);
  const said = message.value;
  const at = typeof said === 'string' && said !== '' ? indexOf(text, said) : -1;
  const start = indexOf(text, '\n    at', at > 0 ? at + (said as string).length : 0);
  if (start < 0) text = `[${text}]`;
  else text = `${slice(text, 0, start)}\n${join(framesOf(c, error, slice(text, start + 1)), '\n')}`;
  if (c.indentation > 0) text = replaceAll(text, '\n', `\n${repeat(' ', c.indentation)}`);
  return { text, shown };
}

/** Names the class of an error when its `name` does not. */
function withClassName(stack: string, constructor: string | null, name: unknown, tag: string): string {
  if (typeof name !== 'string') return stack;
  let { length } = name;
  const isUsual =
    endsWith(name, 'Error') &&
    startsWith(stack, name) &&
    (stack.length === length || stack[length] === ':' || stack[length] === '\n');
  if (constructor !== null && !isUsual) return stack;
  let fallback = 'Error';
  if (constructor === null) {
    const start =
      match(/^([A-Z][a-z_ A-Z0-9[\]()-]+)(?::|\n {4}at)/, stack) ?? match(/^([a-z_A-Z0-9-]*Error)$/, stack);
    fallback = start?.[1] ?? '';
    ({ length } = fallback);
    fallback ||= 'Error';
  }
  const own = slice(prefix(constructor, tag, fallback), 0, -1);
  if (name === own) return stack;
  if (!includes(own, name)) return `${own} [${name}]${slice(stack, length)}`;
  return length === 0 ? `${own}: ${stack}` : own + slice(stack, length);
}

/** The frames without those that the cause has as well, and without repeated ones. */
function framesOf(c: Context, error: object, stack: string): string[] {
  const frames = split(stack, '\n');
  const { value: cause } = propertyOf(error, 'cause');
  if (cause === undefined || cause === null || !types.isNativeError(cause)) return frames;
  const causeStack = stackText(c, cause);
  const start = indexOf(causeStack, '\n    at');
  if (start < 0) return frames;
  const { length, first } = commonFrames(frames, split(slice(causeStack, start + 1), '\n'));
  if (length === 0) return frames;
  const shown: string[] = [];
  for (let i = 0; i < frames.length; i++) {
    if (i === first + 1) shown[shown.length] = `    ... ${length - 2} lines matching cause stack trace ...`;
    if (i <= first || i >= first + length - 1) shown[shown.length] = frames[i]!;
  }
  return shown;
}

function commonFrames(own: string[], others: string[]): { length: number; first: number } {
  for (let first = 0; first < own.length - 3; first++) {
    let at = 0;
    while (at < others.length && others[at] !== own[first]) at++;
    let length = 0;
    while (
      first + length < own.length &&
      at + length < others.length &&
      own[first + length] === others[at + length]
    )
      length++;
    if (length > 3) return { length, first };
  }
  return { length: 0, first: 0 };
}

// Lines

function laidOut(
  c: Context,
  output: string[],
  base: string,
  open: string,
  close: string,
  isList: boolean,
  level: number,
  value: object,
): string {
  const start = `${base ? `${base} ` : ''}${open}`;
  let lines = output;
  if (c.compact >= 1) {
    if (isList && output.length > 6) lines = inColumns(c, output, value as ArrayLike<unknown>);
    if (c.current - level < c.compact && lines.length === output.length) {
      const taken = output.length + c.indentation + open.length + base.length + 10;
      if (fits(c, output, taken, base)) {
        const line = join(output, ', ');
        if (!includes(line, '\n')) return `${start} ${line} ${close}`;
      }
    }
  }
  const indentation = `\n${repeat(' ', c.indentation)}`;
  return `${start}${indentation}  ${join(lines, `,${indentation}  `)}${indentation}${close}`;
}

function fits(c: Context, output: string[], taken: number, base: string): boolean {
  let length = output.length + taken;
  if (length + output.length > c.breakLength) return false;
  for (let i = 0; i < output.length; i++) length += output[i]!.length;
  return length <= c.breakLength && !includes(base, '\n');
}

/** Puts the elements of a long list side by side. */
function inColumns(c: Context, output: string[], value: ArrayLike<unknown>): string[] {
  const hasRest = c.maxArrayLength < output.length;
  const count = hasRest ? output.length - 1 : output.length;
  const widths: number[] = [];
  let total = 0;
  let longest = 0;
  for (let i = 0; i < count; i++) {
    const width = widthOf(output[i]!);
    widths[i] = width;
    total += width + 2;
    longest = max(longest, width);
  }
  const widest = longest + 2;
  if (widest * 3 + c.indentation >= c.breakLength || (total / widest <= 5 && longest > 6)) return output;
  const biased = max(widest - 3 - sqrt(widest - total / output.length), 1);
  const columns = min(
    round(sqrt(2.5 * biased * count) / biased),
    floor((c.breakLength - c.indentation) / widest),
    c.compact * 4,
    15,
  );
  if (columns <= 1) return output;
  const columnWidths: number[] = [];
  for (let i = 0; i < columns; i++) {
    let width = 0;
    for (let j = i; j < count; j += columns) width = max(width, widths[j]!);
    columnWidths[i] = width + 2;
  }
  let isNumeric = true;
  for (let i = 0; i < output.length; i++)
    if (typeof value[i] !== 'number' && typeof value[i] !== 'bigint') isNumeric = false;
  const lines: string[] = [];
  for (let i = 0; i < count; i += columns) {
    const end = min(i + columns, count);
    let line = '';
    for (let j = i; j < end; j++) {
      const isLast = j === end - 1;
      const text = isLast ? output[j]! : `${output[j]!}, `;
      const width = columnWidths[j - i]! + output[j]!.length - widths[j]! - (isLast ? 2 : 0);
      line += isNumeric ? padStart(text, width) : isLast ? text : padEnd(text, width);
    }
    lines[lines.length] = line;
  }
  if (hasRest) lines[lines.length] = output[count]!;
  return lines;
}

/** Columns that a text takes in a terminal. */
export function widthOf(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    if (charCodeAt(text, i) >= 127) return width + widthOfRest(normalize(slice(text, i), 'NFC'));
    if (charCodeAt(text, i) >= 32) width++;
  }
  return width;
}

function widthOfRest(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = codePointAt(text, i)!;
    if (code > 0xffff) i++;
    if (!isIn(NO_WIDTH, code)) width += isIn(DOUBLE_WIDTH, code) ? 2 : 1;
  }
  return width;
}

type Range = [first: number, last: number];
const isIn = (ranges: Range[], code: number): boolean => {
  for (let i = 0; i < ranges.length; i++) if (code >= ranges[i]![0] && code <= ranges[i]![1]) return true;
  return false;
};
const NO_WIDTH: Range[] = [
  [0, 0x1f],
  [0x7f, 0x9f],
  [0x300, 0x36f],
  [0x200b, 0x200f],
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f],
  [0xe0100, 0xe01ef],
];
const DOUBLE_WIDTH: Range[] = [
  [0x1100, 0x115f],
  [0x2329, 0x232a],
  [0x2e80, 0x303e],
  [0x3040, 0x3247],
  [0x3250, 0x4dbf],
  [0x4e00, 0xa4c6],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6b],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x1b000, 0x1b001],
  [0x1f200, 0x1f251],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

// `console.log`

const BUILTINS = without(getOwnPropertyNames(globalThis), (name) => !test(/^[A-Z][a-zA-Z0-9]+$/, name));

/** Whether `%s` shows the object itself, because its class has no text of its own. */
function hasPlainText(value: object): boolean {
  let object = value;
  while (isProxy(object)) object = targetOf(object)!;
  const properties = object as Properties;
  const hasText = typeof properties.toString === 'function';
  const hasPrimitive = typeof properties[toPrimitive] === 'function';
  if (!hasText && !hasPrimitive) return true;
  const isOwner = (at: object): boolean =>
    (hasText && hasOwn(at, 'toString')) || (hasPrimitive && hasOwn(at, toPrimitive));
  if (isOwner(object)) return false;
  let owner = getPrototypeOf(object) as object;
  while (!isOwner(owner)) owner = getPrototypeOf(owner) as object;
  const constructor: unknown = getOwnPropertyDescriptor(owner, 'constructor')?.value;
  return typeof constructor === 'function' && has(BUILTINS, constructor.name);
}

const circularMessage = ((): string => {
  const circle: { self?: unknown } = {};
  circle.self = circle;
  return firstLineOf(() => stringify(circle));
})();
function firstLineOf(run: () => unknown): string {
  try {
    run();
    return '';
  } catch (error) {
    return split((error as Error).message, '\n')[0]!;
  }
}

function asJson(value: unknown): string {
  try {
    return stringify(value);
  } catch (error) {
    if (error instanceof TypeError && split(error.message, '\n')[0] === circularMessage) return '[Circular]';
    throw error;
  }
}

const converted = (value: unknown, convert: (value: never) => number): string =>
  typeof value === 'bigint'
    ? numberText(value)
    : numberText(typeof value === 'symbol' ? NaN : convert(value as never));

/** What stands for the placeholder `%` + `letter`; null when there is no such placeholder. */
function placed(letter: string, value: unknown, options: InspectOptions): string | null {
  switch (letter) {
    case 's':
      if (typeof value === 'number' || typeof value === 'bigint') return numberText(value);
      if (typeof value !== 'object' || value === null || !hasPlainText(value)) return textOf(value);
      return inspect(value, { ...options, depth: 0, compact: 3 });
    case 'j':
      return asJson(value);
    case 'd':
      return converted(value, toNumber);
    case 'i':
      return converted(value, toInteger);
    case 'f':
      return converted(value, toFloat);
    case 'O':
      return inspect(value, options);
    case 'o':
      return inspect(value, { ...options, depth: 4 });
    case 'c':
      return '';
    default:
      return null;
  }
}

/** The text that `console.log` writes for its arguments. */
export function format(args: readonly unknown[], options: InspectOptions = {}): string {
  const { 0: first, length } = args;
  let text = '';
  let used = 0;
  if (typeof first === 'string') {
    if (length === 1) return first;
    let last = 0;
    for (let i = 0; i < first.length - 1; i++) {
      if (first[i] !== '%') continue;
      const letter = first[++i]!;
      if (letter === '%') {
        text += slice(first, last, i);
        last = i + 1;
      } else if (used + 1 < length) {
        const value = placed(letter, args[used + 1], options);
        if (value === null) continue;
        used++;
        text += slice(first, last, i - 1) + value;
        last = i + 1;
      }
    }
    text += slice(first, last);
    used++;
  }
  for (; used < length; used++) {
    const value = args[used];
    text += (used > 0 ? ' ' : '') + (typeof value === 'string' ? value : inspect(value, options));
  }
  return text;
}
