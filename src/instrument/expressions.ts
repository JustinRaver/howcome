import type * as acorn from 'acorn';
import { type Code, type Generator, literalValue } from './context.js';
import { classExpression, functionExpression } from './functions.js';
import { assignPattern } from './patterns.js';
import type { Node } from './scope.js';
import { type LiteralValue, SiteKind } from './sites.js';
import { printLikeV8 } from './text.js';

const BINARY_METHODS: Record<string, string> = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
  '/': 'div',
  '%': 'mod',
  '**': 'pow',
  '==': 'eq',
  '!=': 'ne',
  '===': 'seq',
  '!==': 'sne',
  '<': 'lt',
  '<=': 'le',
  '>': 'gt',
  '>=': 'ge',
  '&': 'and',
  '|': 'or',
  '^': 'xor',
  '<<': 'shl',
  '>>': 'shr',
  '>>>': 'ushr',
  in: 'has',
  instanceof: 'inst',
};
const UNARY_METHODS: Record<string, string> = {
  '!': 'not',
  '-': 'neg',
  '+': 'pos',
  '~': 'inv',
  typeof: 'type',
};
const LOGICAL_METHODS: Record<string, string> = { '&&': 'land', '||': 'lor', '??': 'lnull' };

export const quote = (text: string): string =>
  JSON.stringify(text).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

/** Name of a property that is written in the source, or null when it is computed. */
export function staticKey(node: { computed: boolean; key: Node }): string | null {
  if (node.computed) return null;
  if (node.key.type === 'Identifier') return node.key.name;
  if (node.key.type === 'PrivateIdentifier') return `#${node.key.name}`;
  return String((node.key as acorn.Literal).value);
}

export const isAnonymousFunction = (node: Node): boolean =>
  node.type === 'ArrowFunctionExpression' ||
  ((node.type === 'FunctionExpression' || node.type === 'ClassExpression') && !node.id);

/** Gives an anonymous function the name that the original position would have given it. */
export function withName(name: string, node: Node, code: string): string {
  if (!isAnonymousFunction(node)) return code;
  // V8 overrides a static `name` of a class behind a computed key, but `"__proto__":` would set the prototype.
  const key = name === '__proto__' ? `[${quote(name)}]` : quote(name);
  return `{${key}:${code}}[${quote(name)}]`;
}

/** Code for an expression whose value is not used. */
export function discard(g: Generator, node: Node): string {
  if (node.type === 'AssignmentExpression') return assignment(g, node, false).c;
  if (node.type === 'UpdateExpression') return update(g, node, false).c;
  return expression(g, node).c;
}

export function expression(g: Generator, node: Node): Code {
  const code = translate(g, node);
  const position = errorPosition(node);
  return { c: g.at(node) + (position === node.start ? '' : g.mapTo(position)) + code.c, o: code.o };
}

/** Where V8 says that an exception in this expression happened. */
function errorPosition(node: Node): number {
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression')
    return node.callee.property.start;
  return node.type === 'MemberExpression' ? node.property.start : node.start;
}

function constant(g: Generator, node: Node, value: LiteralValue, text: string): Code {
  return { c: text, o: String(-g.site(SiteKind.Literal, node, { v: value })) };
}

function translate(g: Generator, node: Node): Code {
  const { h, register: o } = g;
  switch (node.type) {
    case 'Literal':
      return constant(g, node, literalValue(node), node.raw ?? g.text(node));
    case 'Identifier':
      return identifier(g, node);
    case 'ThisExpression': {
      const origin = g.thisOrigin();
      return { c: 'this', o: origin === '0' ? String(-g.site(SiteKind.This, node)) : origin };
    }
    case 'TemplateLiteral':
      return template(g, node);
    case 'TaggedTemplateExpression':
      return taggedTemplate(g, node);
    case 'BinaryExpression': {
      const s = g.site(SiteKind.Binary, node, { t: node.operator });
      if (node.left.type === 'PrivateIdentifier') {
        const t = g.fn.temporary();
        const right = expression(g, node.right);
        const test = `(${t}=${g.registered(right)},#${node.left.name} in ${t})`;
        return { c: `${h}.result(${s},${g.decision},${test},${o},0)`, o };
      }
      const left = expression(g, node.left);
      const right = expression(g, node.right);
      const method = BINARY_METHODS[node.operator]!;
      return { c: `${h}.${method}(${s},${g.decision},${g.operands(left)},${g.operands(right)})`, o };
    }
    case 'LogicalExpression': {
      const s = g.site(SiteKind.Logical, node, { t: node.operator });
      const left = expression(g, node.left);
      const d = g.fn.temporary();
      const test = `${d}=${h}.${LOGICAL_METHODS[node.operator]!}(${s},${g.decision},${g.operands(left)})`;
      const right = g.under(d, () => expression(g, node.right));
      return { c: `(${test},${h}.t?${h}.pick(${s},${d},${g.operands(right)}):${h}.v)`, o };
    }
    case 'ConditionalExpression': {
      const s = g.site(SiteKind.Conditional, node);
      const test = expression(g, node.test);
      const d = g.fn.temporary();
      const [yes, no] = g.under(d, () => [expression(g, node.consequent), expression(g, node.alternate)]);
      const pick = (code: Code) => `${h}.pick(${s},${d},${g.operands(code)})`;
      return {
        c: `(${d}=${h}.test(${s},${g.decision},${g.operands(test)}),${h}.t?${pick(yes)}:${pick(no)})`,
        o,
      };
    }
    case 'UnaryExpression':
      return unary(g, node);
    case 'UpdateExpression':
      return update(g, node, true);
    case 'AssignmentExpression':
      return assignment(g, node, true);
    case 'MemberExpression':
      return member(g, node);
    case 'ChainExpression': {
      const link = chain(g, node.expression);
      return { c: `(${link.guard}${g.registered(link)})`, o };
    }
    case 'CallExpression':
      return call(g, node);
    case 'NewExpression': {
      const s = g.site(SiteKind.New, node, { t: printLikeV8(node.callee as Node) });
      const callee = expression(g, node.callee as Node);
      const args = argumentsArray(g, node.arguments);
      const prepare = `${h}.create(${s},${g.decision},${g.operands(callee)},${args})`;
      return { c: `${h}.done(${prepare},${g.mapTo(node.start)}${h}.construct(${h}.f,${h}.a))`, o };
    }
    case 'SequenceExpression': {
      const last = expression.bind(null, g);
      const parts = node.expressions.slice(0, -1).map((e) => discard(g, e));
      const code = last(node.expressions[node.expressions.length - 1]!);
      return { c: `(${parts.join()},${g.registered(code)})`, o };
    }
    case 'ObjectExpression':
      return objectLiteral(g, node);
    case 'ArrayExpression':
      return arrayLiteral(g, node);
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      return functionExpression(g, node);
    case 'ClassExpression':
      return classExpression(g, node);
    case 'YieldExpression': {
      const s = g.site(SiteKind.Yield, node);
      const value = node.argument ? expression(g, node.argument) : { c: 'void 0', o: String(-s) };
      if (node.delegate) {
        const target = `${h}.delegate(${s},${g.decision},${g.operands(value)},${g.prefix}cell)`;
        return { c: `(yield* ${target})`, o };
      }
      const out = `${h}.yielding(${s},${g.decision},${g.operands(value)},${g.prefix}cell)`;
      return { c: `${h}.resumed(${s},${g.decision},yield ${out},${g.prefix}cell)`, o };
    }
    case 'AwaitExpression': {
      const s = g.site(SiteKind.Await, node);
      const t = g.fn.temporary();
      const value = expression(g, node.argument);
      return {
        c: `${h}.awaited(${h}.awaiting(${s},${g.decision},${t}=${value.c},${value.o}),await ${t})`,
        o,
      };
    }
    case 'ImportExpression': {
      const s = g.site(SiteKind.DynamicImport, node);
      const source = expression(g, node.source);
      const options = node.options ? `,${expression(g, node.options).c}` : '';
      const t = g.fn.temporary();
      const load = `import((${t}=${g.registered(source)})${options})`;
      return { c: `${h}.result(${s},${g.decision},${load},${o},0)`, o };
    }
    case 'MetaProperty':
      return { c: g.text(node), o: String(-g.site(SiteKind.Global, node, { t: g.text(node) })) };
    case 'ParenthesizedExpression':
      return expression(g, node.expression);
    default:
      throw new Error(`Unexpected ${node.type}`);
  }
}

function identifier(g: Generator, node: acorn.Identifier): Code {
  const { h, register: o } = g;
  const { name } = node;
  const binding = g.binding(node);
  if (!binding) {
    if (name === 'undefined') return constant(g, node, { u: 1 }, name);
    if (name === 'NaN' || name === 'Infinity') return constant(g, node, { n: name }, name);
    const s = g.site(SiteKind.Global, node, { t: name });
    return name in globalThis || name === 'arguments'
      ? { c: name, o: String(-s) }
      : { c: name, o: `${h}.globalOrigin(${quote(name)},${-s})` };
  }
  if (binding.kind === 'import') {
    return { c: `${h}.imported(${g.moduleIndex},${quote(name)},${name})`, o };
  }
  const known = g.staticOrigin(binding);
  if (known) return { c: name, o: String(known) };
  return { c: name, o: g.shadow(name) };
}

/** Whether evaluating the node cannot change the origin of anything. */
const isInert = (node: Node): boolean =>
  node.type === 'Literal' ||
  node.type === 'Identifier' ||
  node.type === 'ThisExpression' ||
  isAnonymousFunction(node);

/** Code for values that are evaluated in place, and the code that lists their origins afterwards. */
export function inPlace(g: Generator, nodes: readonly Node[]): { code: string; origin: string }[] {
  const allInert = nodes.every(isInert);
  return nodes.map((node) => {
    const { c, o } = expression(g, node);
    if (allInert && o !== g.register) return { code: c, origin: o };
    if (/^-\d+$/.test(o)) return { code: c, origin: o };
    const value = g.fn.temporary();
    const origin = g.fn.temporary();
    return { code: `(${value}=${c},${origin}=${o},${value})`, origin };
  });
}

function template(g: Generator, node: acorn.TemplateLiteral): Code {
  const quasi = (i: number) => g.text(node.quasis[i]!).replaceAll('\r\n', '\n');
  if (node.expressions.length === 0) {
    return constant(g, node, node.quasis[0]!.value.cooked ?? '', `\`${quasi(0)}\``);
  }
  const s = g.site(SiteKind.Template, node);
  const parts = inPlace(g, node.expressions);
  let text = `\`${quasi(0)}`;
  parts.forEach(({ code }, i) => (text += `\${${code}}${quasi(i + 1)}`));
  return {
    c: `${g.h}.text(${s},${g.decision},${text}\`,[${parts.map((p) => p.origin).join()}])`,
    o: g.register,
  };
}

function taggedTemplate(g: Generator, node: acorn.TaggedTemplateExpression): Code {
  const { h } = g;
  const s = g.site(SiteKind.Call, node, { t: printLikeV8(node.tag) });
  const callee = calleeCode(g, node.tag);
  const strings = -g.site(SiteKind.Literal, node.quasi, { v: g.text(node.quasi) });
  const values: string[] = [];
  let text = `\`${g.text(node.quasi.quasis[0]!)}`;
  node.quasi.expressions.forEach((e, i) => {
    const { c, o } = expression(g, e);
    const value = g.fn.temporary();
    const origin = g.fn.temporary();
    values.push(value, origin);
    text += `\${(${value}=${c},${origin}=${o},0)}${g.text(node.quasi.quasis[i + 1]!)}`;
  });
  const args = `[${[`${h}.strings${text}\``, strings, ...values].join()}]`;
  return invoke(g, node, `${s},${g.decision},${callee},${args}`);
}

function unary(g: Generator, node: acorn.UnaryExpression): Code {
  const { h, register: o } = g;
  const argument = node.argument as Node;
  if (node.operator === 'delete') return deletion(g, node, argument);
  if (node.operator === 'void') {
    const s = g.site(SiteKind.Literal, node, { v: { u: 1 } });
    return { c: `void ${g.fn.scoped(() => `(${discard(g, argument)})`)}`, o: String(-s) };
  }
  if (
    (node.operator === '-' || node.operator === '+') &&
    argument.type === 'Literal' &&
    typeof argument.value === 'number'
  ) {
    const value = node.operator === '-' ? -argument.value : argument.value;
    const encoded =
      Object.is(value, -0) || !Number.isFinite(value)
        ? { n: Object.is(value, -0) ? '-0' : String(value) }
        : value;
    // The space keeps `- -1` from becoming a decrement.
    return constant(g, node, encoded, ` ${node.operator}${argument.raw}`);
  }
  const s = g.site(SiteKind.Unary, node, { t: node.operator });
  if (node.operator === 'typeof' && argument.type === 'Identifier' && !g.binding(argument)) {
    // Asking for the type of an undeclared name must not throw.
    const origin = identifier(g, argument).o;
    return { c: `${h}.result(${s},${g.decision},typeof ${argument.name},${origin},0)`, o };
  }
  const operand = expression(g, argument);
  return { c: `${h}.${UNARY_METHODS[node.operator]!}(${s},${g.decision},${g.operands(operand)})`, o };
}

function deletion(g: Generator, node: acorn.UnaryExpression, argument: Node): Code {
  const { h, register: o } = g;
  const s = g.site(SiteKind.Delete, node);
  const target = argument.type === 'ChainExpression' ? argument.expression : argument;
  if (target.type !== 'MemberExpression' || target.object.type === 'Super') {
    return { c: `${h}.result(${s},${g.decision},delete ${g.text(argument)},0,0)`, o };
  }
  const base = argument.type === 'ChainExpression' ? chain(g, target.object as Node) : null;
  let object: Code = base ?? expression(g, target.object as Node);
  let guard = base?.guard ?? '';
  if (target.optional) ({ guard, object } = shortCircuit(g, target, { ...object, guard }));
  const key = keyCode(g, target);
  const method = g.strict ? 'remove' : 'removeSloppy';
  const code = `${h}.${method}(${s},${g.decision},${g.operands(object)},${key})`;
  return { c: guard ? `(${guard}${code})` : code, o };
}

/** Code for the key of a member access as two operands: the key and its origin. */
function keyCode(g: Generator, node: acorn.MemberExpression): string {
  if (node.computed) return g.operands(expression(g, node.property as Node));
  return `${quote((node.property as acorn.Identifier).name)},0`;
}

function member(g: Generator, node: acorn.MemberExpression): Code {
  return read(g, node, node.object.type === 'Super' ? null : expression(g, node.object));
}

/** Reads a property of an object that is already evaluated; null means `super`. */
function read(g: Generator, node: acorn.MemberExpression, object: Code | null, asMethod = false): Code {
  const { h, register: o } = g;
  const s = g.site(SiteKind.Member, node, node.computed ? undefined : { t: propertyName(node) });
  if (!object) {
    const t = g.fn.temporary();
    const key = node.computed
      ? g.registered(expression(g, node.property as Node))
      : quote(propertyName(node));
    const value = `super[${t}=${key}]`;
    return { c: `${h}.superRead(${s},${g.decision},this,${g.thisOrigin()},${value},${t})`, o };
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

function propertyName(node: acorn.MemberExpression): string {
  const property = node.property;
  if (property.type === 'PrivateIdentifier') return `#${property.name}`;
  return (property as acorn.Identifier).name;
}

interface Link extends Code {
  /** Conditions of the form `test ? undefined : ` that come before the code. */
  guard: string;
}

function shortCircuit(g: Generator, node: Node, base: Link): { guard: string; object: Code } {
  const s = g.site(SiteKind.Optional, node);
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  const test = `${g.h}.nullish(${s},${g.decision},${value}=${base.c},${origin}=${base.o})`;
  return { guard: `${base.guard}${test}?void 0:`, object: { c: value, o: origin } };
}

/** An optional chain. Everything after a `?.` is skipped when the value before it is null or undefined. */
function chain(g: Generator, node: Node): Link {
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
function calleeCode(g: Generator, callee: Node): string {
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

function invoke(g: Generator, node: Node, prepared: string): Code {
  const { h } = g;
  return {
    c: `${h}.done(${h}.call(${prepared}),${g.mapTo(errorPosition(node))}${h}.apply(${h}.f,${h}.self,${h}.a))`,
    o: g.register,
  };
}

function call(g: Generator, node: acorn.CallExpression): Code {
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
function argumentsArray(g: Generator, nodes: readonly (acorn.Expression | acorn.SpreadElement)[]): string {
  const parts = nodes.map((node) => {
    if (node.type !== 'SpreadElement') return g.operands(expression(g, node));
    const s = g.site(SiteKind.Spread, node, { t: printLikeV8(node.argument) });
    return `${g.h}.spread(${s},${g.decision},${g.operands(expression(g, node.argument))}),0`;
  });
  return `[${parts.join()}]`;
}

function objectLiteral(g: Generator, node: acorn.ObjectExpression): Code {
  const { h, register: o } = g;
  const layout: ([string | null, number] | [string | null])[] = [];
  const dynamic: string[] = [];
  const s = g.site(SiteKind.Object, node, { p: layout });
  const capture = (code: Code): string => {
    const value = g.fn.temporary();
    const origin = g.fn.temporary();
    dynamic.push(origin);
    return `(${value}=${code.c},${origin}=${code.o},${value})`;
  };
  const properties = node.properties.map((property) => {
    if (property.type === 'SpreadElement') {
      layout.push([null, 0]);
      const value = g.fn.temporary();
      dynamic.push(value);
      const { c, o: from } = expression(g, property.argument);
      const origin = g.fn.temporary();
      dynamic.push(origin);
      return `...(${value}=${c},${origin}=${from},${value})`;
    }
    const key = staticKey(property);
    let keyText = key === null ? '' : property.shorthand ? key : g.keyMark(property) + g.text(property.key);
    if (key === null) {
      const t = g.fn.temporary();
      keyText = `[${t}=${h}.key(${g.registered(expression(g, property.key))})]`;
      if (property.kind === 'init') dynamic.push(t);
    }
    if (property.method || property.kind !== 'init') {
      const head = property.kind === 'init' ? '' : `${property.kind} `;
      const fn = property.value as acorn.FunctionExpression;
      const method = functionExpression(g, fn, { head, key: keyText, span: property });
      if (property.kind === 'init') {
        layout.push(key === null ? [null] : [key, Number(method.o)]);
        if (key === null) dynamic.push(method.o);
      }
      return method.c;
    }
    if (key === '__proto__' && !property.shorthand) return `${keyText}:${expression(g, property.value).c}`;
    const value = expression(g, property.value);
    if (/^-\d+$/.test(value.o)) {
      // Stays directly behind the key: an anonymous function takes its name from there.
      layout.push(key === null ? [null] : [key, Number(value.o)]);
      if (key === null) dynamic.push(value.o);
      return `${keyText}:${value.c}`;
    }
    layout.push([key]);
    return `${keyText}:${capture(value)}`;
  });
  return { c: `${h}.object(${s},${g.decision},{${properties.join()}},[${dynamic.join()}])`, o };
}

function arrayLiteral(g: Generator, node: acorn.ArrayExpression): Code {
  const { h, register: o } = g;
  const layout: (number | null)[] = [];
  const dynamic: string[] = [];
  const s = g.site(SiteKind.Array, node, { e: layout });
  const elements = node.elements.map((element) => {
    if (!element) {
      layout.push(null);
      return '';
    }
    const t = g.fn.temporary();
    if (element.type === 'SpreadElement') {
      layout.push(0);
      dynamic.push(t);
      const site = g.site(SiteKind.Spread, element, { t: printLikeV8(element.argument) });
      return `...(${t}=${h}.spread(${site},${g.decision},${g.operands(expression(g, element.argument))})).values`;
    }
    const code = expression(g, element);
    if (/^-\d+$/.test(code.o)) {
      layout.push(Number(code.o));
      return code.c;
    }
    layout.push(0);
    const origin = g.fn.temporary();
    dynamic.push(origin);
    return `(${t}=${code.c},${origin}=${code.o},${t})`;
  });
  const holeAtEnd = node.elements.length > 0 && !node.elements[node.elements.length - 1];
  const list = elements.join() + (holeAtEnd ? ',' : '');
  return { c: `${h}.array(${s},${g.decision},[${list}],[${dynamic.join()}])`, o };
}

/** A property that is about to be read and written: object and key are evaluated once. */
interface Reference {
  setup: string;
  read(): Code;
  write(value: Code): Code;
}

export function reference(g: Generator, node: acorn.MemberExpression, writeNode: Node): Reference {
  const { h, register: o } = g;
  const value = g.fn.temporary();
  const writeSite = (extra?: string) =>
    g.site(SiteKind.MemberWrite, writeNode, extra === undefined ? undefined : { t: extra });
  if (node.object.type === 'Super') {
    const key = g.fn.temporary();
    const setup = `${key}=${node.computed ? g.registered(expression(g, node.property as Node)) : quote(propertyName(node))}`;
    const s = g.site(SiteKind.Member, node);
    return {
      setup,
      read: () => ({
        c: `${h}.superRead(${s},${g.decision},this,${g.thisOrigin()},super[${key}],${key})`,
        o,
      }),
      write: (code) => {
        const target = `${writeSite()},${g.decision},this,${g.thisOrigin()},${key}`;
        return { c: `${h}.superWrite(${target},super[${key}]=${code.c},${code.o})`, o };
      },
    };
  }
  const object = expression(g, node.object);
  const origin = g.fn.temporary();
  let setup = `${value}=${object.c},${origin}=${object.o}`;
  const target: Code = { c: value, o: origin };
  if (node.property.type === 'PrivateIdentifier') {
    const name = node.property.name;
    return {
      setup,
      read: () => read(g, node, target),
      write: (code) => {
        const s = writeSite(`#${name}`);
        const store = `${value}.#${name}=${code.c}`;
        return {
          c: `${h}.privateWrite(${s},${g.decision},${value},${origin},"#${name}",${store},${code.o})`,
          o,
        };
      },
    };
  }
  const suffix = g.strict ? '' : 'Sloppy';
  if (!node.computed) {
    const name = propertyName(node);
    return {
      setup,
      read: () => read(g, node, target),
      write: (code) => ({
        c: `${h}.set${suffix}(${writeSite(name)},${g.decision},${value},${origin},${quote(name)},${g.operands(code)})`,
        o,
      }),
    };
  }
  const key = g.fn.temporary();
  const keyOrigin = g.fn.temporary();
  const keyValue = expression(g, node.property as Node);
  setup += `,${key}=${keyValue.c},${keyOrigin}=${keyValue.o}`;
  const pair = `${value},${origin},${key},${keyOrigin}`;
  return {
    setup,
    read: () => ({
      c: `${h}.at(${g.site(SiteKind.Member, node)},${g.decision},${value},${origin},${key}=${h}.keyOf(${value},${key}),${keyOrigin})`,
      o,
    }),
    write: (code) => ({
      c: `${h}.put${suffix}(${writeSite()},${g.decision},${pair},${g.operands(code)})`,
      o,
    }),
  };
}

/** Writes a variable and notes where its value came from. The register holds the new origin afterwards. */
export function writeVariable(
  g: Generator,
  id: acorn.Identifier,
  value: Code,
  site: Node,
  used: boolean,
): Code {
  const { h, register: o } = g;
  const { name } = id;
  const binding = g.binding(id);
  const tail = used ? `,${o}=${g.shadow(name)},${name}` : '';
  if (!binding) {
    const s = g.site(SiteKind.Assign, site, { t: name });
    return {
      c: `(${name}=${value.c},${h}.globalWrite(${s},${g.decision},${quote(name)},${name},${value.o}))`,
      o,
    };
  }
  if (binding.kind === 'import' || g.staticOrigin(binding)) {
    return { c: `(${name}=${g.registered(value)})`, o };
  }
  const s = g.site(SiteKind.Assign, site, { t: name });
  return {
    c: `(${name}=${value.c},${g.shadow(name)}=${h}.assign(${s},${g.decision},${name},${value.o})${tail})`,
    o,
  };
}

function assignment(g: Generator, node: acorn.AssignmentExpression, used: boolean): Code {
  const { h, register: o } = g;
  const left = node.left as Node;
  if (left.type === 'ObjectPattern' || left.type === 'ArrayPattern')
    return assignPattern(g, left, node.right, used);
  if (left.type === 'Identifier') {
    if (node.operator === '=') {
      const value = expression(g, node.right);
      // Without the parentheses, `(name) = function () {}` would give the function a name.
      const hidden = node.start !== left.start && isAnonymousFunction(node.right);
      return writeVariable(g, left, hidden ? { ...value, c: `(0,${value.c})` } : value, node, used);
    }
    const current = identifier(g, left);
    if (node.operator === '&&=' || node.operator === '||=' || node.operator === '??=') {
      return logicalAssignment(g, node, current, (value) => writeVariable(g, left, value, node, true));
    }
    const operator = node.operator.slice(0, -1);
    const s = g.site(SiteKind.Binary, node, { t: operator });
    const before = g.at(left) + g.operands(current);
    const result = `${h}.${BINARY_METHODS[operator]!}(${s},${g.decision},${before},${g.operands(expression(g, node.right))})`;
    return storeResult(g, left, result, used);
  }
  const member = left as acorn.MemberExpression;
  if (node.operator === '=') {
    if (member.object.type === 'Super' || member.property.type === 'PrivateIdentifier') {
      const target = reference(g, member, node);
      return { c: `(${g.at(left)}${target.setup},${target.write(expression(g, node.right)).c})`, o };
    }
    const method = (member.computed ? 'put' : 'set') + (g.strict ? '' : 'Sloppy');
    const s = g.site(SiteKind.MemberWrite, node, member.computed ? undefined : { t: propertyName(member) });
    const object = g.operands(expression(g, member.object));
    const key = member.computed ? keyCode(g, member) : quote(propertyName(member));
    const value = expression(g, node.right);
    return { c: `${h}.${method}(${s},${g.decision},${object},${key},${g.operands(value)})`, o };
  }
  const target = reference(g, member, node);
  if (node.operator === '&&=' || node.operator === '||=' || node.operator === '??=') {
    const code = logicalAssignment(g, node, target.read(), (value) => target.write(value));
    return { c: `(${g.at(left)}${target.setup},${code.c})`, o };
  }
  const operator = node.operator.slice(0, -1);
  const s = g.site(SiteKind.Binary, node, { t: operator });
  const before = g.operands(target.read());
  const result = `${h}.${BINARY_METHODS[operator]!}(${s},${g.decision},${before},${g.operands(expression(g, node.right))})`;
  return { c: `(${g.at(left)}${target.setup},${target.write({ c: result, o }).c})`, o };
}

function logicalAssignment(
  g: Generator,
  node: acorn.AssignmentExpression,
  current: Code,
  write: (value: Code) => Code,
): Code {
  const s = g.site(SiteKind.Logical, node, { t: node.operator });
  const d = g.fn.temporary();
  const test = `${d}=${g.h}.${LOGICAL_METHODS[node.operator.slice(0, 2)]!}(${s},${g.decision},${g.operands(current)})`;
  const stored = g.under(d, () => write(expression(g, node.right)));
  return { c: `(${test},${g.h}.t?${g.registered(stored)}:${g.h}.v)`, o: g.register };
}

/** Stores the result of an operation whose own event also stands for the new value of the variable. */
function storeResult(g: Generator, id: acorn.Identifier, result: string, used: boolean): Code {
  const { register: o } = g;
  const binding = g.binding(id);
  const tail = used ? `,${id.name}` : '';
  if (!binding)
    return { c: `(${id.name}=${result},${g.h}.globals.set(${quote(id.name)},${o}),${id.name})`, o };
  if (binding.kind === 'import' || g.staticOrigin(binding)) {
    return { c: `(${id.name}=${result})`, o };
  }
  return { c: `(${id.name}=${result},${g.shadow(id.name)}=${o}${tail})`, o };
}

function update(g: Generator, node: acorn.UpdateExpression, used: boolean): Code {
  const { h, register: o } = g;
  const step = node.operator === '++' ? 1 : -1;
  const s = g.site(SiteKind.Update, node, { t: node.operator });
  const argument = node.argument as Node;
  const wantsOld = used && !node.prefix;
  // `stepped` leaves the old number in `old` and its origin in `oldOrigin`.
  const stepped = (code: Code) => `${h}.step(${s},${g.decision},${g.operands(code)},${step})`;
  if (argument.type === 'Identifier') {
    const stored = storeResult(g, argument, stepped(identifier(g, argument)), used && node.prefix);
    return { c: wantsOld ? `(${stored.c},${o}=${h}.oldOrigin,${h}.old)` : stored.c, o };
  }
  const target = reference(g, argument as acorn.MemberExpression, node);
  const value = target.read();
  if (!wantsOld) return { c: `(${target.setup},${target.write({ c: stepped(value), o }).c})`, o };
  const old = g.fn.temporary();
  const oldOrigin = g.fn.temporary();
  const result = g.fn.temporary();
  const remember = `${result}=${stepped(value)},${old}=${h}.old,${oldOrigin}=${h}.oldOrigin`;
  const write = target.write({ c: `(${remember},${result})`, o });
  return { c: `(${target.setup},${write.c},${o}=${oldOrigin},${old})`, o };
}
