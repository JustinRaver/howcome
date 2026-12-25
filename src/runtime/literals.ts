import { types } from 'node:util';
import { notDestructurable, notReadable, typeError } from './messages.js';
import { EventKind } from '../trace/kinds.js';
import { isObject } from './core.js';
import { newSlots, Origins, type Slots } from './heap.js';
import { type Loose, Properties } from './properties.js';
import { define, List, listOf, SafeMap } from './safe.js';

const { apply, getOwnPropertyDescriptor: reflectGetOwnPropertyDescriptor, ownKeys } = Reflect;

const { getOwnPropertyDescriptor, hasOwn } = Object;

const isEnumerable = Object.prototype.propertyIsEnumerable;
/** The keys that a spread copies. A proxy has told them already, and must not be asked again. */
function enumerable(object: object): PropertyKey[] {
  const found: PropertyKey[] = new List();
  if (types.isProxy(object)) return found;
  const keys = ownKeys(object);
  for (let i = 0; i < keys.length; i++)
    if (apply(isEnumerable, object, [keys[i]!])) found[found.length] = keys[i]!;
  return found;
}

/** The values of a spread, collected before they are used. */
export interface SpreadValues {
  values: unknown[];
  origins: (number | undefined)[];
  end: number;
}

/** Objects and arrays that the source writes down or takes apart. */
export class Literals extends Properties {
  private readonly layouts = new SafeMap<number, Slots>();

  object(s: number, d: number, object: object, dynamic: unknown[]): object {
    const layout = this.extraOf(s).p!;
    const shadow = this.heap.shadow(object);
    if (dynamic.length === 0) {
      let shared = this.layouts.get(s);
      if (!shared) {
        shared = newSlots();
        for (let i = 0; i < layout.length; i++) {
          const entry = layout[i]!;
          if (entry[0] !== null && entry.length > 1) shared[entry[0]] = entry[1]!;
        }
        this.layouts.set(s, shared);
      }
      shadow.shared = shared;
      this.o = this.log.write(EventKind.Create, s, d, 0, 0, this.list([shadow.id, -1]), object);
      return object;
    }
    const named = newSlots();
    /** Keys whose last value came from a spread. */
    const spread = new SafeMap<PropertyKey, { from: unknown; origin: number }>();
    let next = 0;
    for (let i = 0; i < layout.length; i++) {
      const entry = layout[i]!;
      const key = entry[0];
      const origin = entry.length > 1 ? entry[1] : undefined;
      if (key === null && origin === 0) {
        const from = dynamic[next++];
        const source = { from, origin: dynamic[next++] as number };
        const copied = isObject(from) ? enumerable(from) : [];
        for (let i = 0; i < copied.length; i++) spread.set(copied[i]!, source);
        continue;
      }
      const name = key ?? (dynamic[next++] as PropertyKey);
      named[name] = key !== null && origin !== undefined ? origin : (dynamic[next++] as number);
      spread.delete(typeof name === 'number' ? `${name}` : name);
    }
    spread.forEach((source, key) => {
      const descriptor = getOwnPropertyDescriptor(object, key);
      // An accessor that is written after the spread has replaced the copy.
      if (descriptor && hasOwn(descriptor, 'value'))
        named[key] = this.copied(source.from as object, key, descriptor.value, source.origin, s, d);
    });
    return this.madeObject(s, d, object, named, 0);
  }

  /** Origin of a property that was copied from another object. */
  copied(from: object, key: PropertyKey, value: unknown, container: number, s: number, d: number): number {
    if (this.isProxy(from)) return this.carried(0, value, s, d, container);
    this.heap.see(from);
    return this.partOf(from, this.heap.shadow(from), key, value, container, s, d);
  }

  array(s: number, d: number, array: unknown[], dynamic: unknown[]): unknown[] {
    const layout = this.extraOf(s).e!;
    const shadow = this.heap.shadow(array);
    if (dynamic.length === 0) {
      shadow.elements = new Origins(listOf(layout) as number[]);
      this.o = this.log.write(EventKind.Create, s, d, 0, 0, this.list([shadow.id, -1]), array);
      return array;
    }
    const elements: number[] = new List();
    const ends: number[] = new List();
    let next = 0;
    for (let i = 0; i < layout.length; i++) {
      const origin = layout[i];
      if (origin !== 0) elements[elements.length] = origin ?? 0;
      else {
        const item = dynamic[next++];
        if (typeof item === 'number') elements[elements.length] = item;
        else {
          const { origins, end } = item as SpreadValues;
          for (let j = 0; j < origins.length; j++) elements[elements.length] = origins[j] ?? 0;
          ends[ends.length] = end;
        }
      }
    }
    return this.created(s, d, array, elements, ends);
  }

  /** A new array whose elements have known origins. `ends` decided how many there are. */
  private created(s: number, d: number, array: unknown[], elements: number[], ends: number[]): unknown[] {
    const shadow = this.heap.shadow(array);
    shadow.elements = new Origins(elements);
    const pairs: number[] = new List();
    for (let i = 0; i < elements.length; i++) {
      pairs[2 * i] = -(i + 1);
      pairs[2 * i + 1] = elements[i]!;
    }
    for (let i = 0; i < ends.length; i++) pairs[pairs.length] = ends[i]!;
    const list = this.list([shadow.id, elements.length], pairs);
    this.o = this.log.write(EventKind.Create, s, d, 0, ends.length, list, array);
    return array;
  }

  // Destructuring

  coercible(s: number, d: number, value: unknown, origin: number): void {
    if (value !== null && value !== undefined) return;
    const { t: text = '', v, r: isRead } = this.extraOf(s);
    const key = v === undefined ? undefined : String(v);
    const message = isRead ? notReadable(value, key) : notDestructurable(text, value, key);
    const error = typeError(message);
    this.throws(s, d, error, origin, 0);
    throw error;
  }

  restProperties(s: number, d: number, object: object, oo: number, taken: PropertyKey[]): object {
    const excluded = new SafeMap<PropertyKey, true>();
    for (let i = 0; i < taken.length; i++) {
      const key = taken[i]!;
      excluded.set(typeof key === 'number' ? `${key}` : key, true);
    }
    const source = Object(object) as Loose;
    const rest: Loose = {};
    const keys = ownKeys(source);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (!excluded.has(key) && reflectGetOwnPropertyDescriptor(source, key)?.enumerable)
        define(rest, key, source[key], true);
    }
    const named = newSlots();
    const copied = ownKeys(rest);
    for (let i = 0; i < copied.length; i++) {
      const key = copied[i]!;
      named[key] = this.copied(source, key, rest[key], oo, s, d);
    }
    return this.madeObject(s, d, rest, named, oo);
  }

  /** A new object whose properties have known origins. `from` is what it was made from. */
  madeObject(s: number, d: number, object: object, named: Slots, from: number): object {
    const shadow = this.heap.shadow(object);
    shadow.named = named;
    const pairs: number[] = new List();
    const keys = ownKeys(named);
    for (let i = 0; i < keys.length; i++) {
      pairs[2 * i] = this.log.key(keys[i]!);
      pairs[2 * i + 1] = named[keys[i]!]!;
    }
    const list = this.list([shadow.id, pairs.length / 2], pairs);
    this.o = this.log.write(EventKind.Create, s, d, from, 0, list, object);
    return object;
  }
}
