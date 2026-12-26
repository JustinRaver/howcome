import { types } from 'node:util';
import { List, SafeMap, SafeWeakMap } from './safe.js';

const { getPrototypeOf } = Object;

interface Known {
  site: number;
  keys: PropertyKey[];
  /** How often an object has asked for each name, when several of its classes come from the same source. */
  asked: WeakMap<object, number[]>;
}

/** The calculated names of the fields of a class: the class calculates them once, and each new object uses them. */
export class FieldKeys {
  /** By the class and by its prototype. */
  private readonly known = new SafeWeakMap<object, Known>();
  private readonly last = new SafeMap<number, PropertyKey[]>();

  define(site: number, made: { prototype: object }, keys: PropertyKey[]): void {
    const entry = { site, keys, asked: new SafeWeakMap<object, number[]>() };
    this.known.set(made, entry);
    this.known.set(made.prototype, entry);
    this.last.set(site, keys);
  }

  /** `self` is the new object, or the class itself for a static field. */
  find(site: number, self: object, index: number): PropertyKey {
    const found: Known[] = new List();
    for (let at: object | null = self; at && !types.isProxy(at); at = getPrototypeOf(at) as object | null) {
      const entry = this.known.get(at);
      if (entry?.site !== site) continue;
      if (at === self) return entry.keys[index]!;
      found[found.length] = entry;
    }
    // `Reflect.construct` can give an object another prototype.
    if (found.length === 0) return this.last.get(site)![index]!;
    if (found.length === 1) return found[0]!.keys[index]!;
    // A mixin that was applied more than once. The fields of the parent class come first.
    const { asked } = found[0]!;
    const counts: number[] = asked.get(self) ?? new List();
    asked.set(self, counts);
    const before = counts[index] ?? 0;
    counts[index] = before + 1;
    return found[found.length - 1 - (before % found.length)]!.keys[index]!;
  }
}
