// What a value looks like in an answer, computed from the value itself. It is written apart from the code in `src`.
import { types } from 'node:util';

const MOST = 100;
export const LONGEST = 4000;
/** Stands in front of a key that is a symbol and no text. */
export const SYMBOL = '@';
const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';

function kindOf(value) {
  if (types.isProxy(value)) return 'Proxy';
  if (typeof value === 'function') return 'Function';
  if (Array.isArray(value) || types.isTypedArray(value)) return 'Array';
  for (const kind of ['Map', 'Set', 'Date', 'RegExp', 'Promise']) if (types[`is${kind}`](value)) return kind;
  return types.isNativeError(value) ? 'Error' : 'Object';
}

const primitive = (value) => {
  if (typeof value === 'string') return ['string', value];
  if (typeof value === 'bigint') return ['bigint', String(value)];
  if (typeof value === 'symbol') return ['symbol', symbolText(value)];
  if (typeof value === 'number') return ['number', Object.is(value, -0) ? '-0' : String(value)];
  return [String(value)];
};

function nameOf(fn) {
  const what = Object.getOwnPropertyDescriptor(fn, 'prototype')?.writable === false ? 'class' : 'function';
  return typeof fn.name === 'string' && fn.name ? `${what} ${fn.name}` : `a ${what}`;
}

const generatorName = (value) => (Symbol.asyncIterator in value ? 'an async generator' : 'a generator');

const symbols = new Map();

/** Symbols with the same description are different keys. The second one that a program makes is the "2nd Symbol(id)". */
export function symbolText(symbol) {
  const name = `Symbol(${symbol.description ?? ''})`;
  const same = symbols.get(name) ?? [];
  symbols.set(name, same);
  if (!same.includes(symbol)) same.push(symbol);
  const number = same.indexOf(symbol) + 1;
  return number === 1 ? name : `${number}${{ 2: 'nd', 3: 'rd' }[number] ?? 'th'} ${name}`;
}

function classNameOf(value) {
  if (types.isGeneratorObject(value)) return generatorName(value);
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null) return '';
  const own = (key) => Object.getOwnPropertyDescriptor(prototype, key)?.value;
  const name = typeof own('constructor') === 'function' ? own('constructor').name : own(Symbol.toStringTag);
  return typeof name === 'string' ? name : '';
}

/** A value as plain data that can be compared: two levels in full, the third with its size only. */
export function tree(value, level = 0) {
  if (!isObject(value)) return primitive(value);
  const kind = kindOf(value);
  if (kind === 'Function') return ['Function', nameOf(value)];
  if (kind === 'Proxy' || kind === 'Promise') return [kind];
  if (kind === 'Date') return [kind, value.getTime()];
  if (kind === 'RegExp') return [kind, String(value), value.lastIndex];
  const className = classNameOf(value);
  if (kind === 'Array') {
    if (level === 2) return [kind, className, value.length];
    const parts = Array.from({ length: Math.min(value.length, MOST) }, (_, i) =>
      Object.hasOwn(value, i) ? property(value, i, level) : null,
    );
    return [kind, className, value.length, parts];
  }
  if (level === 2) return [kind, className];
  if (kind === 'Map')
    return [kind, className, [...value].slice(0, MOST).map((pair) => pair.map((x) => tree(x, level + 1)))];
  if (kind === 'Set') return [kind, className, [...value].slice(0, MOST).map((x) => tree(x, level + 1))];
  const parts = keysOf(value).map((key) => [
    typeof key === 'symbol' ? SYMBOL + symbolText(key) : key,
    property(value, key, level),
  ]);
  return [kind, className, Object.fromEntries(parts.slice(0, MOST).sort(([a], [b]) => (a < b ? -1 : 1)))];
}

/** What `console.log` lists: enumerable properties, those with a symbol as their key at the end. */
const keysOf = (object) => [
  ...Object.keys(object),
  ...Object.getOwnPropertySymbols(object).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(object, key),
  ),
];

function property(object, key, level) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return 'value' in descriptor ? tree(descriptor.value, level + 1) : ['getter'];
}

const shorten = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
/** Of a longer text, only the beginning is recorded, so nobody can say that all of it is a name. */
const isName = (key) => key.length <= LONGEST && /^[\w$]+$/.test(key);
const keyText = (key) =>
  typeof key === 'symbol' ? show(key) : shorten(isName(key) ? key : JSON.stringify(key), 60);

/** The text for a value with room for about `most` characters. */
export function show(value, most = 60, level = 0) {
  if (typeof value === 'string') return shorten(JSON.stringify(value), most);
  if (typeof value === 'symbol') {
    const text = symbolText(value);
    return text.length > most ? `${shorten(text.slice(0, -1), most - 1)})` : text;
  }
  if (typeof value === 'bigint') return `${value}n`;
  if (!isObject(value)) return Object.is(value, -0) ? '-0' : String(value);
  const kind = kindOf(value);
  if (kind === 'Function') return nameOf(value);
  if (kind === 'Proxy' || kind === 'Promise') return `a ${kind}`;
  if (kind === 'Date') return Number.isNaN(value.getTime()) ? 'Invalid Date' : `Date ${value.toISOString()}`;
  if (kind === 'RegExp') return String(value);
  const className = classNameOf(value);
  if (kind === 'Error') {
    const message = Object.getOwnPropertyDescriptor(value, 'message')?.value;
    const name = className || 'Error';
    return message === undefined ? name : shorten(`${name}: ${message}`, most);
  }
  const usual = kind === 'Array' ? 'Array' : 'Object';
  const prefix = className && className !== usual ? `${className} ` : '';
  const inner = Math.max(12, Math.floor(most / 2));
  const at = (object, key) => {
    if (!Object.hasOwn(object, key)) return 'empty';
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return 'value' in descriptor ? show(descriptor.value, inner, level + 1) : '[Getter]';
  };
  if (kind === 'Array') {
    const { length } = value;
    if (level > 1) return `${prefix}[${length} element${length === 1 ? '' : 's'}]`;
    return prefix + list('[', length, (i) => at(value, i), ']', most);
  }
  const names = keysOf(value);
  if (names.length === 0 && types.isGeneratorObject(value)) return generatorName(value);
  if (names.length === 0 && / Iterator$/.test(className))
    return `a ${className}`.replace(/^a (?=[AEIOU])/, 'an ');
  if (level > 1) return `${prefix}{…}`;
  if (kind === 'Map') {
    const entries = [...value];
    const entry = (i) => entries[i].map((x) => show(x, inner, level + 1)).join(' → ');
    return prefix + list('{ ', entries.length, entry, ' }', most);
  }
  if (kind === 'Set') {
    const members = [...value];
    return prefix + list('{ ', members.length, (i) => show(members[i], inner, level + 1), ' }', most);
  }
  const entry = (i) => `${keyText(names[i])}: ${at(value, names[i])}`;
  return prefix + list('{ ', names.length, entry, ' }', most);
}

function list(open, count, item, close, most) {
  if (count === 0) return open.trim() + close.trim();
  const parts = [];
  let length = 0;
  for (let i = 0; i < count; i++) {
    const text = item(i);
    if (i > 0 && length + text.length > most) {
      parts.push(`… ${count - i} more`);
      break;
    }
    parts.push(text);
    length += text.length + 2;
  }
  return open + parts.join(', ') + close;
}
