import type * as acorn from 'acorn';
import { keyCode, propertyName, read } from './access.js';
import type { Code, Generator } from './context.js';
import {
  BINARY_METHODS,
  expression,
  identifier,
  isAnonymousFunction,
  lastPosition,
  lastPositionOfTarget,
  LOGICAL_METHODS,
  quote,
} from './expressions.js';
import { assignPattern } from './patterns.js';
import type { BindingKind, Node } from './scope.js';
import { SiteKind } from './sites.js';

/** A property that is about to be read and written: object and key are evaluated once. */
interface Reference {
  setup: string;
  read(): Code;
  write(value: Code): Code;
}

export function reference(
  g: Generator,
  node: acorn.MemberExpression,
  writeNode: acorn.AssignmentExpression | acorn.UpdateExpression | acorn.MemberExpression,
): Reference {
  const { h, register: o } = g;
  const isPrefix = writeNode.type === 'UpdateExpression' && writeNode.prefix;
  const writePlace = isPrefix
    ? g.mapTo(node.property.start)
    : 'operator' in writeNode
      ? g.mapToOperator(node, writeNode.operator)
      : '';
  const value = g.fn.temporary();
  const writeSite = (extra?: string) =>
    g.site(SiteKind.MemberWrite, writeNode, extra === undefined ? undefined : { t: extra });
  if (node.object.type === 'Super') {
    const key = g.fn.temporary();
    const setup = `${key}=${node.computed ? g.registered(expression(g, node.property as Node)) : quote(propertyName(g, node))}`;
    const s = g.site(SiteKind.Member, node);
    return {
      setup,
      read: () => ({
        c: `${h}.superRead(${s},${g.decision},this,${g.thisOrigin()},${h}.entered,super[${key}],${key})`,
        o,
      }),
      write: (code) => {
        const target = `${writeSite()},${g.decision},this,${g.thisOrigin()},${key}`;
        const given = g.fn.temporary();
        const checked = `${h}.superValue(${g.decision},${code.c},${given}=${code.o})`;
        return { c: `${h}.superWrite(${target},super[${key}]=${checked},${given})`, o };
      },
    };
  }
  const object = expression(g, node.object);
  const origin = g.fn.temporary();
  let setup = `${value}=${object.c},${origin}=${object.o}`;
  const target: Code = { c: value, o: origin };
  if (node.property.type === 'PrivateIdentifier') {
    const key = g.privateKey(node.property);
    const { name } = node.property;
    return {
      setup,
      read: () => read(g, node, target),
      write: (code) => {
        const s = writeSite(key);
        const store = `${value}.#${name}${writePlace}=${code.c}`;
        return {
          c: `${h}.privateWrite(${s},${g.decision},${value},${origin},${quote(key)},${store},${code.o})`,
          o,
        };
      },
    };
  }
  const suffix = g.strict ? '' : 'Sloppy';
  const readPosition = lastPositionOfTarget(g, node) ?? writeNode.start;
  if (!node.computed) {
    const name = propertyName(g, node);
    return {
      setup,
      read: () => read(g, node, target, false, readPosition),
      write: (code) => ({
        c: `${writePlace}${h}.set${suffix}(${writeSite(name)},${g.decision},${value},${origin},${quote(name)},${g.operands(code)})`,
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
      c: `${g.mapTo(readPosition)}${h}.at(${g.site(SiteKind.Member, node)},${g.decision},${value},${origin},${key}=${h}.keyOf(${value},${key}),${keyOrigin})`,
      o,
    }),
    write: (code) => ({
      c: `${writePlace}${h}.put${suffix}(${writeSite()},${g.decision},${pair},${g.operands(code)})`,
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
  const place = site.type === 'AssignmentExpression' ? g.mapToOperator(id, site.operator) : '';
  if (!binding) {
    const s = g.site(SiteKind.Assign, site, { t: name });
    return {
      c: `(${name}=${value.c},${h}.globalWrite(${s},${g.decision},${quote(name)},${name},${value.o}))`,
      o,
    };
  }
  if (binding.kind === 'import' || g.staticOrigin(binding)) {
    return { c: `(${name}${place}=${g.registered(value)})`, o };
  }
  const s = g.site(SiteKind.Assign, site, { t: name });
  return {
    c: `(${name}${place}=${value.c},${g.shadow(name)}=${h}.assign(${s},${g.decision},${name},${value.o})${tail})`,
    o,
  };
}

const FIXED = new Set<BindingKind>(['const', 'using', 'import']);
/** Such a variable never gets another value: the engine throws, and no event may tell of a change. */
const isFixed = (g: Generator, node: Node): boolean =>
  node.type === 'Identifier' && FIXED.has(g.binding(node)?.kind ?? 'var');

export function assignment(g: Generator, node: acorn.AssignmentExpression, used: boolean): Code {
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
    if (isFixed(g, left)) {
      const value = expression(g, node.right);
      const place = g.mapToOperator(left, node.operator);
      return { c: `(${g.at(left)}${left.name}${place}${node.operator}${value.c})`, o };
    }
    const operator = node.operator.slice(0, -1);
    const s = g.site(SiteKind.Binary, node, { t: operator });
    const before = g.at(left) + g.operands(current);
    const place = g.mapTo(lastPosition(g, node.right) ?? left.start);
    const result = `${place}${h}.${BINARY_METHODS[operator]!}(${s},${g.decision},${before},${g.operands(expression(g, node.right))})`;
    return storeResult(g, left, result, used);
  }
  const member = left as acorn.MemberExpression;
  if (node.operator === '=') {
    if (member.object.type === 'Super' || member.property.type === 'PrivateIdentifier') {
      const target = reference(g, member, node);
      return { c: `(${g.at(left)}${target.setup},${target.write(expression(g, node.right)).c})`, o };
    }
    const method = (member.computed ? 'put' : 'set') + (g.strict ? '' : 'Sloppy');
    const s = g.site(
      SiteKind.MemberWrite,
      node,
      member.computed ? undefined : { t: propertyName(g, member) },
    );
    const object = g.operands(expression(g, member.object));
    const key = member.computed ? keyCode(g, member) : quote(propertyName(g, member));
    const value = expression(g, node.right);
    const place = g.mapToOperator(left, '=');
    return { c: `${place}${h}.${method}(${s},${g.decision},${object},${key},${g.operands(value)})`, o };
  }
  const target = reference(g, member, node);
  if (node.operator === '&&=' || node.operator === '||=' || node.operator === '??=') {
    const code = logicalAssignment(g, node, target.read(), (value) => target.write(value));
    return { c: `(${g.at(left)}${target.setup},${code.c})`, o };
  }
  const operator = node.operator.slice(0, -1);
  const s = g.site(SiteKind.Binary, node, { t: operator });
  const before = g.operands(target.read());
  const place = g.mapTo(lastPosition(g, node.right) ?? lastPositionOfTarget(g, member) ?? member.start);
  const result = `${place}${h}.${BINARY_METHODS[operator]!}(${s},${g.decision},${before},${g.operands(expression(g, node.right))})`;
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
  const [count, stored] = g.under(d, () => g.arm(node.right, s, () => write(expression(g, node.right))));
  return { c: `(${test},${g.h}.t?(${count},${g.registered(stored)}):${g.h}.v)`, o: g.register };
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

export function update(g: Generator, node: acorn.UpdateExpression, used: boolean): Code {
  const { h, register: o } = g;
  if (isFixed(g, node.argument as Node)) {
    const place = node.prefix ? '' : g.mapToOperator(node.argument, node.operator);
    const { name } = node.argument as acorn.Identifier;
    const code = node.prefix ? `${node.operator}${name}` : `${name}${place}${node.operator}`;
    return { c: `(${g.at(node)}${code})`, o };
  }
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
  const place = g.mapTo(lastPositionOfTarget(g, argument as acorn.MemberExpression) ?? node.start);
  if (!wantsOld) return { c: `(${target.setup},${target.write({ c: place + stepped(value), o }).c})`, o };
  const old = g.fn.temporary();
  const oldOrigin = g.fn.temporary();
  const result = g.fn.temporary();
  const remember = `${result}=${place}${stepped(value)},${old}=${h}.old,${oldOrigin}=${h}.oldOrigin`;
  const write = target.write({ c: `(${remember},${result})`, o });
  return { c: `(${target.setup},${write.c},${o}=${oldOrigin},${old})`, o };
}
