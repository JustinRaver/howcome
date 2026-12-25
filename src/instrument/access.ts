import type * as acorn from 'acorn';
import type { Code, Generator } from './context.js';
import { errorPosition, expression, inPlace, quote } from './expressions.js';
import type { Node } from './scope.js';
import { SiteKind } from './sites.js';
import { printLikeV8 } from './text.js';

/** Code for the key of a member access as two operands: the key and its origin. */
export function keyCode(g: Generator, node: acorn.MemberExpression): string {
  if (node.computed) return g.operands(expression(g, node.property as Node));
  return `${quote((node.property as acorn.Identifier).name)},0`;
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
): Code {
  const { h, register: o } = g;
  const s = g.site(SiteKind.Member, node, node.computed ? undefined : { t: propertyName(node) });
  if (!object) {
    const t = g.fn.temporary();
    const key = node.computed
      ? g.registered(expression(g, node.property as Node))
      : quote(propertyName(node));
    const value = `super[${t}=${key}]`;
    return { c: `${h}.superRead(${s},${g.decision},this,${g.thisOrigin()},${h}.entered,${value},${t})`, o };
  }
  if (node.property.type === 'PrivateIdentifier') {
    const t = g.fn.temporary();
    const target = `${s},${g.decision},${t}=${object.c},${object.o}`;
    return { c: `${h}.privateRead(${target},${quote(propertyName(node))},${t}.#${node.property.name})`, o };
  }
  if (node.computed) {
    return { c: `${h}.at(${s},${g.decision},${g.operands(object)},${keyCode(g, node)})`, o };
  }
  const method = asMethod ? 'method' : 'get';
  return { c: `${h}.${method}(${s},${g.decision},${g.operands(object)},${quote(propertyName(node))})`, o };
}

export function propertyName(node: acorn.MemberExpression): string {
  const property = node.property;
  if (property.type === 'PrivateIdentifier') return `#${property.name}`;
  return (property as acorn.Identifier).name;
}

interface Link extends Code {
  /** Conditions of the form `test ? undefined : ` that come before the code. */
  guard: string;
}

export function shortCircuit(g: Generator, node: Node, base: Link): { guard: string; object: Code } {
  const s = g.site(SiteKind.Optional, node);
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  const test = `${g.h}.nullish(${s},${g.decision},${value}=${base.c},${origin}=${base.o})`;
  return { guard: `${base.guard}${test}?void 0:`, object: { c: value, o: origin } };
}

/** An optional chain. Everything after a `?.` is skipped when the value before it is null or undefined. */
export function chain(g: Generator, node: Node): Link {
  if (node.type === 'MemberExpression' && node.object.type !== 'Super') {
    const base = chain(g, node.object);
    if (!node.optional) return { guard: base.guard, ...read(g, node, base) };
    const { guard, object } = shortCircuit(g, node, base);
    return { guard, ...read(g, node, object) };
  }
  if (node.type === 'CallExpression' && node.callee.type !== 'Super') {
    const s = g.site(SiteKind.Call, node, { t: printLikeV8(node.callee) });
    const callee = chainCallee(g, node.callee);
    let { guard } = callee;
    let fn: Code = callee.fn;
    if (node.optional) ({ guard, object: fn } = shortCircuit(g, node, { ...fn, guard }));
    const args = argumentsArray(g, node.arguments);
    const code = invoke(g, node, `${s},${g.decision},${callee.receiver},${g.operands(fn)},${args}`);
    return { guard, ...code };
  }
  return { guard: '', ...expression(g, node) };
}

/** The function and the receiver of a call inside an optional chain. */
function chainCallee(g: Generator, callee: Node): { guard: string; receiver: string; fn: Code } {
  if (callee.type === 'ChainExpression') {
    const inner = chainCallee(g, callee.expression);
    if (!inner.guard) return inner;
    // `(a?.b)()` ends the chain at the parenthesis: the call itself always happens.
    const value = `(${inner.guard}${g.registered(inner.fn)})`;
    return { guard: '', receiver: inner.receiver, fn: { c: value, o: g.register } };
  }
  if (callee.type !== 'MemberExpression' || callee.object.type === 'Super') {
    if (callee.type === 'MemberExpression') {
      return { guard: '', receiver: `this,${g.thisOrigin()}`, fn: expression(g, callee) };
    }
    const link = chain(g, callee);
    return { guard: link.guard, receiver: 'void 0,0', fn: link };
  }
  const base = chain(g, callee.object);
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  let guard = `${base.guard}(${value}=${base.c},${origin}=${base.o},false)?0:`;
  const object: Code = { c: value, o: origin };
  if (callee.optional) {
    const s = g.site(SiteKind.Optional, callee);
    guard = `${base.guard}${g.h}.nullish(${s},${g.decision},${value}=${base.c},${origin}=${base.o})?void 0:`;
  }
  return { guard, receiver: `${value},${origin}`, fn: read(g, callee, object, true) };
}

/** Receiver and function of an ordinary call as four operands. */
export function calleeCode(g: Generator, callee: Node): string {
  if (callee.type === 'ChainExpression') {
    const { receiver, fn } = chainCallee(g, callee);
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
    c: `${h}.done(${h}.call(${prepared}),${g.mapTo(errorPosition(node))}${h}.apply(${h}.f,${h}.self,${h}.a))`,
    o: g.register,
  };
}

export function call(g: Generator, node: acorn.CallExpression): Code {
  const { h, register: o } = g;
  if (node.callee.type === 'Super') {
    const s = g.site(SiteKind.New, node, { t: 'super' });
    const frame = g.fn.temporary();
    if (node.arguments.some((a) => a.type === 'SpreadElement')) {
      const args = argumentsArray(g, node.arguments);
      const start = `${frame}=${h}.superCall(${s},${g.decision},${args})`;
      return { c: `(${start},${h}.superDone(${frame},super(...${h}.a)))`, o };
    }
    const parts = inPlace(g, node.arguments as Node[]);
    const values = parts.map(() => g.fn.temporary());
    const flat = parts.flatMap(({ origin }, i) => [values[i]!, origin]);
    const start = `${frame}=${h}.superCall(${s},${g.decision},[${flat.join()}])`;
    const assignments = parts.map(({ code }, i) => `${values[i]!}=${code}`);
    return { c: `(${[...assignments, start].join()},${h}.superDone(${frame},super(${values.join()})))`, o };
  }
  const s = g.site(SiteKind.Call, node, { t: printLikeV8(node.callee) });
  const callee = calleeCode(g, node.callee);
  return invoke(g, node, `${s},${g.decision},${callee},${argumentsArray(g, node.arguments)}`);
}

/** Arguments as one array that alternates values and origins; a spread is one marker object. */
export function argumentsArray(
  g: Generator,
  nodes: readonly (acorn.Expression | acorn.SpreadElement)[],
): string {
  const parts = nodes.map((node) => {
    if (node.type !== 'SpreadElement') return g.operands(expression(g, node));
    const s = g.site(SiteKind.Spread, node, { t: printLikeV8(node.argument) });
    return `${g.h}.spread(${s},${g.decision},${g.operands(expression(g, node.argument))}),0`;
  });
  return `[${parts.join()}]`;
}
