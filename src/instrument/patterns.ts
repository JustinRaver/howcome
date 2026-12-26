import type * as acorn from 'acorn';
import { reference, writeVariable } from './assignments.js';
import type { Code, Generator } from './context.js';
import { expression, quote, staticKey, withName } from './expressions.js';
import type { Node } from './scope.js';
import { SiteKind } from './sites.js';
import { iterableText, printLikeV8 } from './text.js';

/**
 * One step of a destructuring, in evaluation order: `target = value`. A null target means that the value is
 * evaluated only for its effect. The steps can be printed as declarators, as a comma expression or as the
 * elements of a pattern (see `asPattern`).
 */
export type Step = [target: string | null, value: string];

type Mode = 'declare' | 'assign';

/**
 * What an error message calls the value that a pattern takes apart; `key` when it is a property of that. `at` is where
 * V8 reports a value that is not iterable, if not at the pattern.
 */
type Source = { node: Node } | { text: string; key?: string; isDeep?: boolean; at?: number };
const textOf = (source: Source | null): string =>
  source === null ? '' : 'node' in source ? printLikeV8(source.node) : source.text;

/** Steps that take the value `value` apart. In mode `declare` they also create the shadow variables. */
export function patternSteps(
  g: Generator,
  pattern: Node,
  value: Code,
  mode: Mode,
  source: Source | null,
): Step[] {
  const { h, register: o } = g;
  value = { c: g.part(pattern, value.c), o: value.o };
  switch (pattern.type) {
    case 'Identifier': {
      if (mode === 'assign') return [[null, writeVariable(g, pattern, value, pattern, false).c]];
      const s = g.site(SiteKind.Assign, pattern, { t: pattern.name });
      const place = g.shadowOf(pattern);
      const origin = `${h}.assign(${s},${g.decision},${pattern.name},${value.o})`;
      return [
        [g.at(pattern) + pattern.name, value.c],
        place === g.shadow(pattern.name) ? [place, origin] : [null, `(${place}=${origin})`],
      ];
    }
    case 'MemberExpression': {
      const target = reference(g, pattern, pattern);
      const kept = `${g.fn.temporary()}`;
      const origin = g.fn.temporary();
      const write = target.write({ c: kept, o: origin });
      return [[null, `(${target.setup},${kept}=${value.c},${origin}=${value.o},${write.c})`]];
    }
    case 'AssignmentPattern': {
      const from = source && 'at' in source ? source : null;
      return patternSteps(g, pattern.left, withDefault(g, pattern, value), mode, from);
    }
    case 'ObjectPattern':
      return objectSteps(g, pattern, value, mode, source);
    case 'ArrayPattern': {
      const [target, from] = arrayPattern(g, pattern, value, mode, source);
      const rest = pattern.elements[pattern.elements.length - 1];
      const steps: Step[] = [mode === 'declare' ? [target, from] : [null, `(${target}=${from})`]];
      const cells = rest?.type === 'RestElement' ? g.restNames.get(rest) : undefined;
      if (rest?.type === 'RestElement' && cells) {
        steps.push(...patternSteps(g, rest.argument, { c: `${h}.restOf(${cells})`, o }, mode, null));
      }
      return steps;
    }
    default:
      throw new Error(`Unexpected ${pattern.type} in a pattern`);
  }
}

function withDefault(g: Generator, pattern: acorn.AssignmentPattern, value: Code): Code {
  const { h, register: o } = g;
  const s = g.site(SiteKind.Default, pattern, { t: g.text(pattern.left) });
  const kept = g.fn.temporary();
  const origin = g.fn.temporary();
  const d = g.fn.temporary();
  const test = `${kept}=${value.c},${origin}=${value.o},${d}=${h}.missing(${s},${g.decision},${kept},${origin})`;
  const [count, fallback] = g.under(d, () => g.arm(pattern.right, s, () => expression(g, pattern.right)));
  const code =
    pattern.left.type === 'Identifier' ? withName(pattern.left.name, pattern.right, fallback.c) : fallback.c;
  const pick = `${h}.pick(${s},${d},${code},${fallback.o})`;
  return { c: `(${test},${h}.t?(${count},${pick}):(${o}=${origin},${kept}))`, o };
}

function objectSteps(
  g: Generator,
  pattern: acorn.ObjectPattern,
  value: Code,
  mode: Mode,
  source: Source | null,
): Step[] {
  const { h, register: o } = g;
  const object = g.fn.temporary();
  const origin = g.fn.temporary();
  const first = pattern.properties[0];
  const firstKey = first?.type === 'Property' ? staticKey(first) : null;
  // The engine reads the first property, unless a check before that gives a better message.
  const isNested = source !== null && 'key' in source;
  const isPlainKey = first?.type === 'Property' && isPlainTarget(first.value) && firstKey !== null;
  const isRead = isNested
    ? firstKey !== null || first?.type === 'RestElement'
    : firstKey !== null && !isPlainKey;
  const key = isNested && !isRead ? source.key! : firstKey;
  const check = g.site(SiteKind.Destructure, pattern, {
    t: textOf(source),
    ...(key === null ? {} : { v: key }),
    ...(isRead ? { r: true } : {}),
  });
  const place = g.mapTo(firstTarget(pattern).start);
  let setup = `${object}=${value.c},${origin}=${value.o},${place}${h}.coercible(${check},${g.decision},${object},${origin})`;
  const steps: Step[] = [];
  const add = (target: Node, part: Code, key: string | null = null): void => {
    const code = setup ? `(${setup},${part.c})` : part.c;
    setup = '';
    const from = { text: textOf(source), key: key ?? '', isDeep: isNested };
    steps.push(...patternSteps(g, target, { c: code, o: part.o }, mode, from));
  };
  const keys: string[] = [];
  for (const property of pattern.properties) {
    if (property.type === 'RestElement') {
      const s = g.site(SiteKind.Destructure, property);
      const rest = `${h}.restProperties(${s},${g.decision},${object},${origin},[${keys.join()}])`;
      add(property.argument, { c: rest, o });
      continue;
    }
    const s = g.site(SiteKind.Member, property, { t: staticKey(property) ?? '' });
    const name = staticKey(property);
    if (name !== null) {
      keys.push(quote(name));
      add(property.value, { c: `${h}.get(${s},${g.decision},${object},${origin},${quote(name)})`, o }, name);
      continue;
    }
    const key = g.fn.temporary();
    const keyOrigin = g.fn.temporary();
    keys.push(key);
    const computed = expression(g, property.key);
    const read = `${h}.at(${s},${g.decision},${object},${origin},${key}=${h}.key(${computed.c}),${keyOrigin}=${computed.o})`;
    add(property.value, { c: read, o });
  }
  if (setup) steps.push([null, `(${setup})`]);
  return steps;
}

/** Where V8 reports a value that has no properties. */
function firstTarget(pattern: acorn.ObjectPattern): Node {
  const first = pattern.properties[0];
  if (first?.type === 'RestElement') return first.argument;
  return first && !first.computed ? first.value : pattern;
}

/**
 * Array patterns stay array patterns, so that the engine drives the iterator and closes it when a default throws.
 * The recorder hands out one cell per element: `{ c: the cell itself, v: value, o: origin }`.
 */
function arrayPattern(
  g: Generator,
  pattern: acorn.ArrayPattern,
  value: Code,
  mode: Mode,
  source: Source | null,
): [target: string, value: string] {
  const { h } = g;
  // The engine only names what stands in the declaration itself.
  const isNamed = mode === 'declare' && source !== null && !('key' in source);
  const isMember = source !== null && 'node' in source && source.node.type === 'MemberExpression';
  const isPart = source !== null && 'key' in source && source.key !== '' && !source.isDeep;
  const name = !isNamed || isMember ? '' : 'node' in source ? iterableText(source.node) : source.text;
  const text = isPart ? `: ${textOf(source)}` : name;
  const s = g.site(SiteKind.Destructure, pattern, { t: text });
  const elements = pattern.elements.map((element) => {
    const place = mode === 'assign' && element ? placeOf(g, element) : null;
    if (place) return place;
    if (element?.type === 'RestElement') {
      const cells = mode === 'declare' ? g.unique() : g.fn.temporary();
      g.restNames.set(element, cells);
      return `...${cells}`;
    }
    if (!element) return '';
    const cell = mode === 'declare' ? g.unique() : g.fn.temporary();
    const steps = patternSteps(g, element, { c: `${cell}.v`, o: `${cell}.o` }, mode, { text: '', key: '' });
    return `{c:${cell},${asPattern(g, steps, mode)}}=${h}.absent()`;
  });
  const holeAtEnd = pattern.elements.length > 0 && !pattern.elements[pattern.elements.length - 1];
  const from = `${placeOfArray(g, pattern, mode, source)}${h}.cells(${s},${g.decision},${g.operands(value)})`;
  return [`[${elements.join()}${holeAtEnd ? ',' : ''}]`, from];
}

/** Marks where V8 reports a value that has no iterator. */
function placeOfArray(g: Generator, pattern: Node, mode: Mode, source: Source | null): string {
  if (!source || !('node' in source)) return g.mapTo(source?.at ?? pattern.start);
  return mode === 'assign' ? g.mapToOperator(pattern, '=') : g.mapTo(source.node.start);
}

/**
 * A property as the target of an array pattern. The language evaluates `object[key]` before it asks the iterator
 * for the value, so the target is an object that already knows them and stores what it gets.
 */
function placeOf(g: Generator, element: Node): string | null {
  const isRest = element.type === 'RestElement';
  const hasDefault = element.type === 'AssignmentPattern';
  const member = isRest ? element.argument : hasDefault ? element.left : element;
  if (member.type !== 'MemberExpression') return null;
  // The default is evaluated inside an arrow function, where it cannot suspend this one.
  if (hasDefault && (g.fn.isAsync || g.fn.isGenerator)) return null;
  const { h, register: o } = g;
  const target = reference(g, member, member);
  const cell = g.unique();
  let value: Code = isRest ? { c: `${h}.restOf(${cell})`, o } : { c: `${cell}.v`, o: `${cell}.o` };
  if (hasDefault) value = withDefault(g, element, value);
  const kept = g.fn.temporary();
  const origin = g.fn.temporary();
  const store = `${kept}=${value.c},${origin}=${value.o},${target.write({ c: kept, o: origin }).c}`;
  return `${isRest ? '...' : ''}(${target.setup},${h}.place(${cell}=>(${store}))).${isRest ? 'rest' : 'item'}`;
}

/**
 * Prints steps as elements of an object pattern. No object has the property `never`, so every element takes its
 * default, and defaults are evaluated in order. This allows declarations with initial values in places where the
 * language only allows a pattern: parameters, and elements of an array pattern.
 */
export function asPattern(g: Generator, steps: Step[], mode: Mode): string {
  return steps
    .map(([target, value]) => {
      const name = target ?? (mode === 'declare' ? g.unique() : g.fn.temporary());
      return `[${g.h}.never]:${name}=${value}`;
    })
    .join();
}

/** Prints steps as declarators of one declaration. */
export const asDeclarators = (g: Generator, steps: Step[]): string =>
  steps.map(([target, value]) => `${target ?? g.unique()}=${value}`).join();

export function assignPattern(g: Generator, pattern: Node, right: Node, used: boolean): Code {
  const { register: o } = g;
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  const code = expression(g, right);
  const setup = `${value}=${code.c},${origin}=${code.o}`;
  const steps = patternSteps(g, pattern, { c: value, o: origin }, 'assign', { node: right });
  const tail = used ? `,${o}=${origin},${value}` : '';
  return { c: `(${setup},${steps.map(([, step]) => step).join()}${tail})`, o };
}

const isPlainTarget = (target: Node): boolean =>
  target.type === 'Identifier' || target.type === 'ObjectPattern' || target.type === 'ArrayPattern';
