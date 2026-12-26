import type * as acorn from 'acorn';
import { type Code, type Generator, nameOf } from './context.js';
import { errorPosition, expression, inPlace, mapToSpread, quote } from './expressions.js';
import type { Node } from './scope.js';
import { MarkKind, SiteKind } from './sites.js';
import { printLikeV8 } from './text.js';

/** The name of a property. In a chain of calls every name may be on a line of its own. */
const nameCode = (g: Generator, node: acorn.MemberExpression): string =>
  g.part(node.property, quote(propertyName(g, node)));

/** Code for the key of a member access as two operands: the key and its origin. */
export function keyCode(g: Generator, node: acorn.MemberExpression): string {
  if (node.computed) return g.operands(expression(g, node.property as Node));
  return `${nameCode(g, node)},0`;
}

export function member(g: Generator, node: acorn.MemberExpression): Code {
  return read(g, node, node.object.type === 'Super' ? null : expression(g, node.object));
}

/** Reads a property of an object that is already evaluated; null means `super`. */
export function read(
  g: Generator,
  node: acorn.MemberExpression,
  object: Code | null,
  asMethod = false,
  /** Where the engine reports a mistake. */
  position = errorPosition(g, node),
): Code {
  const { h, register: o } = g;
  const s = g.site(SiteKind.Member, node, node.computed ? undefined : { t: propertyName(g, node) });
  if (!object) {
    const t = g.fn.temporary();
    const key = node.computed ? g.registered(expression(g, node.property as Node)) : nameCode(g, node);
    const value = `super[${t}=${key}]`;
    return { c: `${h}.superRead(${s},${g.decision},this,${g.thisOrigin()},${h}.entered,${value},${t})`, o };
  }
  if (node.property.type === 'PrivateIdentifier') {
    const t = g.fn.temporary();
    const target = `${s},${g.decision},${t}=${object.c},${object.o}`;
    const value = `${g.mapTo(position)}${t}.#${node.property.name}`;
    return { c: `${h}.privateRead(${target},${nameCode(g, node)},${value})`, o };
  }
  const place = g.mapTo(position);
  if (node.computed) {
    return { c: `${place}${h}.at(${s},${g.decision},${g.operands(object)},${keyCode(g, node)})`, o };
  }
  const method = asMethod ? 'method' : 'get';
  return { c: `${place}${h}.${method}(${s},${g.decision},${g.operands(object)},${nameCode(g, node)})`, o };
}

export function propertyName(g: Generator, node: acorn.MemberExpression): string {
  const property = node.property;
  if (property.type === 'PrivateIdentifier') return g.privateKey(property);
  return (property as acorn.Identifier).name;
}

interface Link extends Code {
  /** Conditions of the form `test ? undefined : ` that come before the code. */
  guard: string;
}

/** `end` is where the chain ends: everything up to there is skipped. */
export function shortCircuit(
  g: Generator,
  node: acorn.MemberExpression | acorn.CallExpression,
  base: Link,
  end: number,
): { guard: string; object: Code } {
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  const test = nullish(g, node, base, value, origin, end);
  return { guard: `${base.guard}${test}?void 0:`, object: { c: value, o: origin } };
}

/** Code that is true when a chain stops at the `?.` of `node`. */
function nullish(
  g: Generator,
  node: acorn.MemberExpression | acorn.CallExpression,
  base: Code,
  value: string,
  origin: string,
  end: number,
): string {
  const s = g.site(SiteKind.Optional, node);
  const start = node.type === 'MemberExpression' ? node.property.start : node.callee.end;
  const count = g.mark(MarkKind.Arm, { start, end }, s);
  return `(${g.h}.nullish(${s},${g.decision},${value}=${base.c},${origin}=${base.o})||(${count},false))`;
}

/** An optional chain. Everything after a `?.` is skipped when the value before it is null or undefined. */
export function chain(g: Generator, node: Node, end: number): Link {
  if (node.type === 'MemberExpression' && node.object.type !== 'Super') {
    const base = chain(g, node.object, end);
    if (!node.optional) return { guard: base.guard, ...read(g, node, base) };
    const { guard, object } = shortCircuit(g, node, base, end);
    return { guard, ...read(g, node, object) };
  }
  if (node.type === 'CallExpression' && node.callee.type !== 'Super') {
    const s = g.site(SiteKind.Call, node, { t: printLikeV8(node.callee) });
    const callee = chainCallee(g, node.callee, end);
    let { guard } = callee;
    let fn: Code = callee.fn;
    if (node.optional) ({ guard, object: fn } = shortCircuit(g, node, { ...fn, guard }, end));
    const args = argumentsArray(g, node);
    const code = invoke(g, node, `${s},${g.decision},${callee.receiver},${g.operands(fn)},${args}`);
    return { guard, c: g.mapTo(errorPosition(g, node)) + code.c, o: code.o };
  }
  return { guard: '', ...expression(g, node) };
}

/** The function and the receiver of a call inside an optional chain. */
function chainCallee(g: Generator, callee: Node, end: number): { guard: string; receiver: string; fn: Code } {
  if (callee.type === 'ChainExpression') {
    const inner = chainCallee(g, callee.expression, callee.end);
    if (!inner.guard) return inner;
    // `(a?.b)()` ends the chain at the parenthesis: the call itself always happens.
    const value = `(${inner.guard}${g.registered(inner.fn)})`;
    return { guard: '', receiver: inner.receiver, fn: { c: value, o: g.register } };
  }
  if (callee.type !== 'MemberExpression' || callee.object.type === 'Super') {
    if (callee.type === 'MemberExpression') {
      return { guard: '', receiver: `this,${g.thisOrigin()}`, fn: expression(g, callee) };
    }
    const link = chain(g, callee, end);
    return { guard: link.guard, receiver: 'void 0,0', fn: link };
  }
  const base = chain(g, callee.object, end);
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  let guard = `${base.guard}(${value}=${base.c},${origin}=${base.o},false)?0:`;
  const object: Code = { c: value, o: origin };
  if (callee.optional) {
    guard = `${base.guard}${nullish(g, callee, base, value, origin, end)}?void 0:`;
  }
  return { guard, receiver: `${value},${origin}`, fn: read(g, callee, object, true) };
}

/** Receiver and function of an ordinary call as four operands. */
export function calleeCode(g: Generator, callee: Node): string {
  if (callee.type === 'ChainExpression') {
    const { receiver, fn } = chainCallee(g, callee, callee.end);
    const t = g.fn.temporary();
    const origin = g.fn.temporary();
    // The function has to be evaluated before the receiver can be read from its temporaries.
    return `(${t}=${fn.c},${origin}=${fn.o},${receiver.split(',')[0]!}),${receiver.split(',')[1]!},${t},${origin}`;
  }
  if (callee.type !== 'MemberExpression') return `void 0,0,${g.operands(expression(g, callee))}`;
  if (callee.object.type === 'Super') return `this,${g.thisOrigin()},${g.operands(expression(g, callee))}`;
  const object = expression(g, callee.object);
  if (g.isStable(callee.object))
    return `${g.operands(object)},${g.operands(read(g, callee, { ...object, c: g.text(callee.object) }, true))}`;
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  const fn = read(g, callee, { c: value, o: origin }, true);
  return `${value}=${object.c},${origin}=${object.o},${g.operands(fn)}`;
}

export function invoke(g: Generator, node: Node, prepared: string): Code {
  const { h } = g;
  return {
    c: `${h}.done(${h}.call(${prepared}),${g.mapTo(errorPosition(g, node))}${h}.apply(${h}.f,${h}.self,${h}.a))`,
    o: g.register,
  };
}

export function call(g: Generator, node: acorn.CallExpression): Code {
  const { h, register: o } = g;
  if (node.callee.type === 'Super') {
    const s = g.site(SiteKind.New, node, { t: 'super' });
    const frame = g.fn.temporary();
    const self = g.thisOrigin();
    const own = nameOf(g.thisOwner.ownClass!);
    const start = (args: string) =>
      `${frame}=${h}.superCall(${s},${g.decision},${self},${own},new.target,${args})`;
    // From here on `this` exists, and unrecorded code that asked for the object has not told where it comes from.
    const end = (args: string) => `${frame}=${h}.superDone(${frame},super(${args})),${self}=${o},${frame}`;
    if (node.arguments.some((a) => a.type === 'SpreadElement'))
      return { c: `(${start(argumentsArray(g, node))},${end(`...${h}.a`)})`, o };
    const parts = inPlace(g, node.arguments as Node[]);
    const values = parts.map(() => g.fn.temporary());
    const flat = parts.flatMap(({ origin }, i) => [values[i]!, origin]);
    const assignments = parts.map(({ code }, i) => `${values[i]!}=${code}`);
    return { c: `(${[...assignments, start(`[${flat.join()}]`)].join()},${end(values.join())})`, o };
  }
  const s = g.site(SiteKind.Call, node, { t: printLikeV8(node.callee) });
  const callee = calleeCode(g, node.callee);
  return invoke(g, node, `${s},${g.decision},${callee},${argumentsArray(g, node)}`);
}

/** Arguments as one array that alternates values and origins; a spread is one marker object. */
export function argumentsArray(g: Generator, call: acorn.CallExpression | acorn.NewExpression): string {
  const nodes = call.arguments;
  const parts = nodes.map((node, i) => {
    if (node.type !== 'SpreadElement') return g.operands(expression(g, node));
    const isOnlyOne = i === nodes.length - 1 && !nodes.slice(0, i).some((n) => n.type === 'SpreadElement');
    const s = g.site(SiteKind.Spread, node, { t: isOnlyOne ? `...${printLikeV8(node.argument)}` : '' });
    const place = isOnlyOne ? g.mapTo(errorPosition(g, call)) : mapToSpread(g, node.argument);
    return `${place}${g.h}.spread(${s},${g.decision},${g.operands(expression(g, node.argument))}),0`;
  });
  return `[${parts.join()}]`;
}
