import type * as acorn from 'acorn';
import { argumentsArray, call, calleeCode, chain, invoke, keyCode, member, shortCircuit } from './access.js';
import { assignment, update } from './assignments.js';
import { type Code, type Generator, literalValue } from './context.js';
import { classExpression, functionExpression } from './functions.js';
import type { Node } from './scope.js';
import { type LiteralValue, SiteKind } from './sites.js';
import { iterableText, printLikeV8 } from './text.js';

const { stringify } = JSON;
const { isFinite } = Number;
const { is: objectIs } = Object;

export const BINARY_METHODS: Record<string, string> = {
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
export const LOGICAL_METHODS: Record<string, string> = { '&&': 'land', '||': 'lor', '??': 'lnull' };

export const quote = (text: string): string =>
  stringify(text).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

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
  const position = errorPosition(g, node);
  const text = g.at(node) + (position === node.start ? '' : g.mapTo(position)) + code.c;
  return { c: isFunctionOrClass(node) ? text : g.part(node, text), o: code.o };
}

/** These have no code of their own that runs, and an anonymous one takes its name from what is directly around it. */
const isFunctionOrClass = (node: Node): boolean =>
  /^(ArrowFunction|Function|Class)Expression$/.test(node.type);

/** Where V8 says that an exception in this expression happened. */
export function errorPosition(g: Generator, node: Node): number {
  if (node.type === 'CallExpression' && node.callee.type !== 'Super') {
    const { callee } = node;
    const opening = PARENTHESIS.exec(g.source.slice(callee.end, node.end))!;
    const isPlain = !node.optional && !opening[0].includes(')');
    if (isPlain && callee.type === 'Identifier') return callee.start;
    if (isPlain && callee.type === 'MemberExpression' && !callee.computed) return callee.property.start;
    return callee.end + opening[0].length - 1;
  }
  if (node.type === 'TaggedTemplateExpression') return node.quasi.start;
  return node.type === 'MemberExpression' ? node.property.start : node.start;
}

/** What stands between a callee and its arguments: the end of parentheses around it, `?.` and comments. */
const PARENTHESIS = /^(?:[\s)?.]|\/\/.*|\/\*[^]*?\*\/)*\(/;

function constant(g: Generator, node: Node, value: LiteralValue, text: string): Code {
  return { c: text, o: String(-g.site(SiteKind.Literal, node, { v: value })) };
}

function translate(g: Generator, node: Node): Code {
  const { h, register: o } = g;
  switch (node.type) {
    case 'Literal':
      if (node.regex) {
        // Unlike other literals this is an object, and `lastIndex` can change.
        const s = g.site(SiteKind.Object, node, { p: [] });
        return { c: `${g.h}.object(${s},${g.decision},${node.raw!},[])`, o: g.register };
      }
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
      const place = g.mapToOperator(node.left, node.operator);
      return { c: `${place}${h}.${method}(${s},${g.decision},${g.operands(left)},${g.operands(right)})`, o };
    }
    case 'LogicalExpression': {
      const s = g.site(SiteKind.Logical, node, { t: node.operator });
      const left = expression(g, node.left);
      const d = g.fn.temporary();
      const test = `${d}=${h}.${LOGICAL_METHODS[node.operator]!}(${s},${g.decision},${g.operands(left)})`;
      const [count, right] = g.under(d, () => g.arm(node.right, s, () => expression(g, node.right)));
      return { c: `(${test},${h}.t?(${count},${h}.pick(${s},${d},${g.operands(right)})):${h}.v)`, o };
    }
    case 'ConditionalExpression': {
      const s = g.site(SiteKind.Conditional, node);
      const test = expression(g, node.test);
      const d = g.fn.temporary();
      const pick = (arm: Node): string => {
        const [count, code] = g.under(d, () => g.arm(arm, s, () => expression(g, arm)));
        return `(${count},${h}.pick(${s},${d},${g.operands(code)}))`;
      };
      return {
        c: `(${d}=${h}.test(${s},${g.decision},${g.operands(test)}),${h}.t?${pick(node.consequent)}:${pick(node.alternate)})`,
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
      const link = chain(g, node.expression, node.end);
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
      const isCall = node.delegate && node.argument?.type === 'CallExpression';
      const s = g.site(SiteKind.Yield, node, isCall ? { t: 'yield* (intermediate value)' } : undefined);
      const value = node.argument ? expression(g, node.argument) : { c: 'void 0', o: String(-s) };
      if (node.delegate) {
        const target = `${h}.${g.fn.isAsync ? 'delegateAsync' : 'delegate'}(${s},${g.decision},${g.operands(value)},${g.prefix}cell)`;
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
        c: `${h}.awaited(${h}.awaiting(${s},${g.decision},${t}=${value.c},${value.o}),${g.mapTo(node.start)}await ${t})`,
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

export function identifier(g: Generator, node: acorn.Identifier): Code {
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
  return { c: name, o: g.originOf(binding) };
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
    return { code: `(${value}=${c},${origin}=${o},${g.mapTo(node.start)}${value})`, origin };
  });
}

function template(g: Generator, node: acorn.TemplateLiteral): Code {
  const quasi = (i: number) => g.text(node.quasis[i]!).replaceAll('\r\n', '\n');
  if (node.expressions.length === 0) {
    return constant(g, node, node.quasis[0]!.value.cooked ?? '', `\`${quasi(0)}\``);
  }
  const s = g.site(SiteKind.Template, node, { v: node.quasis[0]!.value.cooked! });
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
      objectIs(value, -0) || !isFinite(value) ? { n: objectIs(value, -0) ? '-0' : String(value) } : value;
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
  if (target.type === 'Identifier' || (target.type === 'MemberExpression' && target.object.type === 'Super'))
    return { c: `${h}.result(${s},${g.decision},delete ${g.text(argument)},0,0)`, o };
  // Anything else is only evaluated.
  if (target.type !== 'MemberExpression')
    return { c: `${h}.result(${s},${g.decision},(${discard(g, argument)},true),0,0)`, o };
  const base = argument.type === 'ChainExpression' ? chain(g, target.object as Node, target.end) : null;
  let object: Code = base ?? expression(g, target.object as Node);
  let guard = base?.guard ?? '';
  if (target.optional) ({ guard, object } = shortCircuit(g, target, { ...object, guard }, target.end));
  const key = keyCode(g, target);
  const method = g.strict ? 'remove' : 'removeSloppy';
  // A property of a variable that is missing is reported at the operator.
  const isVariable = target.object.type === 'Identifier';
  const place = isVariable ? '' : g.mapTo(errorPosition(g, target.object as Node));
  const code = `${place}${h}.${method}(${s},${g.decision},${g.operands(object)},${key})`;
  return { c: guard ? `(${guard.replaceAll('?void 0:', '?true:')}${code})` : code, o };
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
      const site = g.site(SiteKind.Spread, element, { t: iterableText(element.argument) });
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
