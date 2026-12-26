import type * as acorn from 'acorn';
import { type Code, FunctionContext, type Generator, nameOf, type OwnClass } from './context.js';
import {
  errorPosition,
  expression,
  isAnonymousFunction,
  mapToLast,
  quote,
  startingAt,
  staticKey,
  withName,
} from './expressions.js';
import { asDeclarators, asPattern, patternSteps, type Step } from './patterns.js';
import {
  type Binding,
  children,
  isFunction,
  type FunctionNode,
  hasSimpleParams,
  hasUseStrict,
  type Node,
  type Scope,
} from './scope.js';
import {
  FIELD_WRAPPER,
  FUNCTION_MARK,
  type FunctionFacts,
  MarkKind,
  MOST_SHARED,
  SiteKind,
} from './sites.js';
import { statements } from './statements.js';

interface MethodHead {
  /** `static`, `get`, `set`. */
  head: string;
  /** Code of the property name. */
  key: string;
  /** The whole method in the source, without `static`. */
  span: { start: number; end: number };
  /** The constructor of a class that extends another one: it has no `this` before it has called `super`. */
  /** For a constructor that has no `this` before it calls `super`. */
  ownClass?: OwnClass | null;
}

export function functionExpression(g: Generator, node: FunctionNode, method?: MethodHead): Code {
  const name = method ? '' : node.type !== 'ArrowFunctionExpression' ? (node.id?.name ?? '') : '';
  const s = g.site(SiteKind.Function, method?.span ?? node, {
    t: name || (method?.key.replace(/^.*;/, '') ?? ''),
    f: {
      name: name || (method ? g.text({ start: node.start, end: node.start }) : ''),
      params: node.params.length,
      ...(node.type === 'ArrowFunctionExpression' ? { arrow: true } : {}),
      ...(node.async ? { async: true } : {}),
      ...(node.generator ? { generator: true } : {}),
    },
  });
  if (g.analysis.leftAlone.has(node)) {
    const code = verbatim(g, node);
    return { c: node.type === 'FunctionDeclaration' ? code : `(${code})`, o: String(-s) };
  }
  const mark = `${FUNCTION_MARK}${s}*/`;
  const { params, body } = g.nested(() => functionParts(g, node, s, method));
  const async = node.async ? 'async ' : '';
  const star = node.generator ? '*' : '';
  let c: string;
  if (method) c = `${method.head}${async}${star}${method.key}${mark}(${params}){${body}}`;
  else if (node.type === 'ArrowFunctionExpression') c = `(${async}(${mark}${params})=>{${body}})`;
  else c = `${async}function${star}${mark}${name && ` ${name}`}(${params}){${body}}`;
  return { c, o: String(-s) };
}

/** The original text of code that runs without being recorded. */
export function verbatim(g: Generator, node: Node): string {
  let offset = node.start;
  const lines = g.text(node).split(/(?<=\r\n|[\n\u2028\u2029]|\r(?!\n))/);
  const text = lines.map((line) => {
    const start = offset;
    offset += line.length;
    return g.mapTo(start) + line;
  });
  return g.at(node) + text.join('');
}

/**
 * Where the parameters are bound:
 * - `simple`: they stay as they are; the body starts with their shadows;
 * - `body`: the function takes placeholders, and the body starts by taking them apart;
 * - `head`: everything happens in a pattern in the parameter list. Generators need this, because their body
 *   starts later than the call, and so do bodies that declare a name again that the parameters use.
 */
type ParameterMode = 'simple' | 'body' | 'head';

function parameterMode(
  node: FunctionNode,
  paramScope: Scope | null,
  bodyScope: Scope,
  late: boolean,
): ParameterMode {
  if (node.generator && !late) return 'head';
  if (!paramScope) return 'simple';
  const taken = new Set([...bodyScope.names.values()].map((b) => b.name));
  for (const name of paramScope.names.keys()) if (taken.has(name)) return 'head';
  for (const name of identifiers(node.params)) if (taken.has(name)) return 'head';
  return 'body';
}

const hasCatch = (node: Node): boolean =>
  node.type === 'CatchClause' || (!isFunction(node) && [...children(node)].some(hasCatch));

function* identifiers(nodes: Iterable<Node>): Generator_<string> {
  for (const node of nodes) {
    if (node.type === 'Identifier') yield node.name;
    yield* identifiers(children(node));
  }
}
type Generator_<T> = globalThis.Generator<T, void, undefined>;

function functionParts(
  g: Generator,
  node: FunctionNode,
  s: number,
  method: MethodHead | undefined,
): { params: string; body: string } {
  const isSetter = !!method?.head.endsWith('set ');
  const wasStrict = g.strict;
  const statementsOfBody = node.body.type === 'BlockStatement' ? node.body.body : null;
  const ownStrict = !!statementsOfBody && hasUseStrict(statementsOfBody);
  if (ownStrict) g.strict = true;
  const isArrow = node.type === 'ArrowFunctionExpression';
  const fn = new FunctionContext('function', g.prefix, node.async, node.generator, isArrow ? g.fn : null);
  fn.ownClass = method?.ownClass ?? null;
  fn.refreshesCallState = node.generator && hasCatch(node.body);
  try {
    const isEarly = g.hoisted.has(node);
    return g.inFunction(fn, fn.decision(), () => {
      const bodyScope = g.analysis.scopes.get(node)!;
      const paramScope = hasSimpleParams(node) ? null : bodyScope.parent;
      // A function with its own "use strict" may only have plain parameters, so its generator starts late.
      const mode = parameterMode(node, paramScope, bodyScope, ownStrict && !wasStrict);
      const start = isEarly ? `${g.h}||${g.prefix}init(),` : '';
      const entry = `${g.decision}=(${start}${g.mark(MarkKind.Function, node)},${g.h}.enter(${s}))`;
      const cell = fn.isAsync || fn.isGenerator ? [`${g.prefix}cell=${g.h}.cell()`] : [];
      if (g.analysis.usesArguments.has(node)) cell.push(`${g.prefix}args=${g.h}.argumentsObject(arguments)`);
      const parameters = bindParameters(g, node, mode);
      const headNames = mode === 'head' ? fn.names.splice(0) : [];
      const main = statementsOfBody
        ? statements(
            g,
            statementsOfBody.filter((x) => !isDirective(x)),
            bodyScope,
          )
        : arrowResult(g, node.body as acorn.Expression);
      const thisSetup = fn.usesThis ? [`${g.prefix}this=${receiver(g, fn)}`] : [];
      const own = ownStrict && !wasStrict ? '"use strict";' : '';
      const end = statementsOfBody && !endsWithJump(statementsOfBody) ? functionEnd(g, node) : '';
      const callState = fn.usesCallState
        ? [`${g.prefix}native=${g.h}.native`, `${g.prefix}entry=${g.prefix}d0`]
        : [];
      if (fn.refreshesCallState) callState.push(`${g.prefix}running=${g.h}.running()`);
      const locals = [...shadowDeclarations(g, bodyScope), ...callState];
      if (fn.usesReturnOrigin) locals.push(`${g.prefix}ret`);
      const first = `${g.prefix}d0`;
      if (mode === 'head') {
        const setup = [entry, ...thisSetup, ...cell].map((x) => x.split(/=(.*)/s) as [string, string]);
        const names = headNames.filter((n) => n !== first).map((n) => `[${g.h}.never]:${n}`);
        const steps = asPattern(g, setup, 'declare');
        const pattern = [...parameters.raw, ...names, steps, parameters.code].filter(Boolean).join();
        const locally = declareLocals([...fn.names, ...locals]);
        const params = [...parameters.placeholders, `...{${pattern}}`].join();
        const body = `${locally}${main}${end}`;
        return isSetter ? wrapSetter(g, params, body) : { params, body };
      }
      const names = fn.names.filter((n) => n !== first);
      const setup = [entry, ...thisSetup, ...cell, ...parameters.raw, ...names, ...locals];
      const params = parameters.placeholders.join();
      const body = `${own}${declareLocals(setup)}${parameters.code}${main}${end}`;
      return isSetter && params.includes('...') ? wrapSetter(g, params, body) : { params, body };
    });
  } finally {
    g.strict = wasStrict;
  }
}

/** Code that tells where the `this` of a function that has just started comes from. */
function receiver(g: Generator, fn: FunctionContext): string {
  if (fn.ownClass || !fn.thisNode) return `${g.h}.receiver`;
  return `${g.h}.receiverOf(${g.site(SiteKind.This, fn.thisNode, { t: 'this' })},this)`;
}

/** A setter must not have a rest parameter. The arrow function inside shares `this` and `super` with it. */
function wrapSetter(g: Generator, params: string, body: string): { params: string; body: string } {
  const value = g.unique();
  // The default keeps the `length` of a setter whose parameter has one.
  const start = params.startsWith('...') ? `${value}=void 0` : value;
  return { params: start, body: `return ((${params})=>{${body}})(${value})` };
}

const isDirective = (node: Node): boolean =>
  node.type === 'ExpressionStatement' && node.directive !== undefined;

const endsWithJump = (body: readonly Node[]): boolean => {
  const last = body[body.length - 1];
  return last?.type === 'ReturnStatement' || last?.type === 'ThrowStatement';
};

export const declareLocals = (names: string[]): string => (names.length ? `var ${names.join()};` : '');

function functionEnd(g: Generator, node: FunctionNode): string {
  const s = g.site(SiteKind.FunctionEnd, { start: node.end - 1, end: node.end });
  const cell = g.fn.isAsync || g.fn.isGenerator ? `,${g.prefix}cell` : '';
  return `${g.at({ start: node.end - 1 })}${g.h}.end(${s},${g.decision},${g.prefix}d0${cell})`;
}

function arrowResult(g: Generator, body: acorn.Expression): string {
  return g.fn.scoped(() => {
    const s = g.site(SiteKind.Return, body);
    const start = startingAt(g, errorPosition(g, body), body);
    const [count, value] = g.arm(body, undefined, () => expression(g, start));
    return `return ${returned(g, s, { ...value, c: `(${count},${value.c})` })}`;
  });
}

export function returned(g: Generator, s: number, value: Code): string {
  const cell = g.fn.isAsync || g.fn.isGenerator ? `,${g.prefix}cell` : '';
  return `${g.h}.returned(${s},${g.decision},${g.prefix}d0,${g.operands(value)}${cell})`;
}

/** The name for the origins of parameters that change together with `arguments`. */
function sharedParameters(g: Generator, node: FunctionNode): string | null {
  const { params } = node;
  if (g.strict || node.type === 'ArrowFunctionExpression' || !g.analysis.usesArguments.has(node)) return null;
  if (params.length === 0 || params.length > MOST_SHARED || params.some((p) => p.type !== 'Identifier'))
    return null;
  const { names } = g.analysis.scopes.get(node)!;
  const own = params.map((param) => names.get((param as acorn.Identifier).name)!);
  // With two parameters of the same name, or a function instead of one, nothing is known about the first.
  if (new Set(own).size < own.length || own.some((b) => b.kind !== 'param' || b.isUntracked)) return null;
  if (!g.analysis.changesArguments.has(node) && !own.some((b) => b.assigned || b.declarations > 1))
    return null;
  const name = g.unique();
  own.forEach((binding, i) => g.shared.set(binding, `${name}.o${i}`));
  return name;
}

interface Parameters {
  placeholders: string[];
  /** Mode `body`: declarators that read the raw arguments. Mode `head`: pattern elements that do so. */
  raw: string[];
  code: string;
}

function bindParameters(g: Generator, node: FunctionNode, mode: ParameterMode): Parameters {
  const { h } = g;
  const noted = (param: Node, name: string, method: string, value: string): string =>
    g.part(param, `${h}.${method}(${g.site(SiteKind.Param, param, { t: name })},${value})`);
  if (mode === 'simple') {
    const shared = sharedParameters(g, node);
    const origins: string[] = [];
    const raw = node.params.map((param, i) => {
      if (param.type === 'Identifier') {
        const origin = noted(param, param.name, 'param', `${i},${param.name}`);
        origins.push(shared ? g.shadow(param.name) : '');
        return `${g.shadow(param.name)}=${origin}`;
      }
      const { name } = (param as acorn.RestElement).argument as acorn.Identifier;
      return `${g.shadow(name)}=${noted(param, name, 'restParam', `${i},${name}`)}`;
    });
    if (shared) raw.push(`${shared}=${h}.parameters(arguments,[${origins}])`);
    return { placeholders: node.params.map((p) => g.at(p) + g.text(p)), raw, code: '' };
  }
  const { params } = node;
  const firstOptional = params.findIndex((p) => p.type === 'AssignmentPattern' || p.type === 'RestElement');
  // `length` of the function counts the parameters before the first one with a default.
  const length = firstOptional < 0 ? params.length : firstOptional;
  const placeholders = params.slice(0, length).map(() => g.unique());
  const extra = g.unique();
  const count = g.unique();
  const raw: string[] = [];
  const steps: Step[] = [];
  const pre: Step[] = [];
  const more = params.length > length;
  const canUseArguments = node.type !== 'ArrowFunctionExpression';
  params.forEach((param, i) => {
    const isRest = param.type === 'RestElement';
    const inner = isRest ? param.argument : param;
    let value = placeholders[i];
    const origin = g.fn.temporary();
    if (isRest) {
      value = g.fn.temporary();
      const list =
        mode === 'head' && canUseArguments
          ? `${h}.tail(arguments,${i})`
          : `${h}.tail(${extra},${i - length})`;
      pre.push([value, list]);
      pre.push([origin, noted(param, g.text(param.argument), 'restParam', `${i},${value}`)]);
    } else {
      if (value === undefined) {
        // In mode `head` the pattern itself declares the name.
        value = mode === 'body' ? g.fn.temporary() : g.unique();
        // An argument that is missing must not be looked up in `Array.prototype`.
        const at = i - length;
        if (mode === 'body') pre.push([value, `${at}<${extra}.length?${extra}[${at}]:void 0`]);
        else {
          if (raw.length === 0) raw.push(`length:${count}`);
          raw.push(`[${at}<${count}?${at}:${h}.never]:${value}`);
        }
      }
      const name = param.type === 'AssignmentPattern' ? g.text(param.left) : g.text(param);
      pre.push([origin, noted(param, name.slice(0, 80), 'param', `${i},${value}`)]);
    }
    const isArrow = node.type === 'ArrowFunctionExpression';
    const at = isArrow ? node.start : g.source.indexOf('(', node.id?.end ?? node.start);
    const source = { text: '', at };
    steps.push(...patternSteps(g, inner, { c: value, o: origin }, 'declare', source));
  });
  if (mode === 'head') {
    // The temporaries are declared before; here they get their values through throw-away names.
    const assigned = pre.map(([target, value]): Step => [null, `${target!}=${value}`]);
    return { placeholders, raw, code: asPattern(g, [...assigned, ...steps], 'declare') };
  }
  const setup = pre.map(([target, value]) => `${target!}=${value}`).join();
  return {
    placeholders: more ? [...placeholders, `...${extra}`] : placeholders,
    raw: [],
    code: `${setup ? `${setup};` : ''}${steps.length ? `let ${asDeclarators(g, steps)};` : ''}`,
  };
}

/** Shadows of the names that exist from the start of a function: `var` variables, and functions that get replaced. */
export function shadowDeclarations(g: Generator, scope: Scope): string[] {
  const declarations: string[] = [];
  for (const binding of scope.names.values()) {
    if (binding.kind === 'var') {
      const node = scope.node.type === 'Program' ? { start: 0, end: 0 } : scope.node;
      const s = g.site(SiteKind.Declaration, binding.value ?? node, { t: binding.name, v: { u: 1 } });
      declarations.push(`${g.shadow(binding.name)}=${-s}`);
    } else declarations.push(...replacedFunction(g, binding));
  }
  return declarations;
}

export function replacedFunction(g: Generator, binding: Binding): string[] {
  if (binding.kind !== 'function' || g.staticOrigin(binding) || !binding.value) return [];
  return [`${g.shadow(binding.name)}=${-g.site(SiteKind.Function, binding.value, { t: binding.name })}`];
}

export function classExpression(g: Generator, node: acorn.Class): Code & { statement: string } {
  const wasStrict = g.strict;
  g.strict = true;
  try {
    const members = node.body.body;
    const hasConstructor = members.some((m) => m.type === 'MethodDefinition' && m.kind === 'constructor');
    const name = node.id?.name ?? '';
    const facts: FunctionFacts = { name, params: 0, isClass: true };
    if (!hasConstructor) facts.defaultConstructor = true;
    const s = g.site(SiteKind.Class, node, { t: name, f: facts });
    const [before, heritage] = heritageOf(g, node.superClass, !!node.id);
    const own = { name: g.unique(), isUsed: false };
    const about = { facts, site: s, isChild: !!node.superClass, own };
    const body = members.map((member) => classMember(g, member, about)).join('');
    if (own.isUsed) g.fn.keep(own.name);
    // It runs before anything can make an object of the class.
    const start = own.isUsed ? `static{${own.name}=this}` : '';
    const code = `class${FUNCTION_MARK}${s}*/${name && ` ${name}`}${heritage}{${start}${body}}`;
    return {
      c: before ? `(${before},${code})` : code,
      o: String(-s),
      statement: `${before && `${before};`}${code}`,
    };
  } finally {
    g.strict = wasStrict;
  }
}

/**
 * Code before a class and its `extends` clause. Printing a class shows the base class only when there is no `(` in
 * front of the body, so code of the recorder for a simple base class has to stand before the class.
 */
function heritageOf(
  g: Generator,
  base: acorn.Expression | null | undefined,
  hasName: boolean,
): [string, string] {
  if (!base) return ['', ''];
  if (base.type === 'Identifier') return ['', ` extends ${g.mapTo(base.start)}${g.text(base)}`];
  const { c } = expression(g, base);
  // Only a class expression that stands alone gets the name of a variable.
  if (!hasName || base.type !== 'MemberExpression' || g.text(base).includes('('))
    return ['', ` extends (${c})`];
  const kept = g.fn.temporary();
  return [`${kept}=${c}`, ` extends ${mapToLast(g, base)}${kept}`];
}

type Member = acorn.ClassBody['body'][number];
type Keyed = { computed: boolean; key: Node };

interface ClassFacts {
  facts: FunctionFacts;
  site: number;
  isChild: boolean;
  own: OwnClass;
}

function classMember(g: Generator, member: Member, about: ClassFacts): string {
  if (member.type === 'StaticBlock') {
    const fn = new FunctionContext('initializer', g.prefix);
    fn.thisCode = String(-about.site);
    const scope = g.analysis.scopes.get(member)!;
    return g.inFunction(fn, fn.decision(), () => {
      const body = statements(g, member.body, scope);
      const names = fn.names.filter((n) => n !== g.decision);
      const locals = declareLocals([
        `${g.decision}=${g.h}.current`,
        ...names,
        ...shadowDeclarations(g, scope),
      ]);
      return `static{${locals}${callStateFor(g, fn)}${body}}`;
    });
  }
  const isStatic = member.static ? 'static ' : '';
  const name =
    member.key.type === 'PrivateIdentifier' ? g.privateKey(member.key) : staticKey(member as Keyed);
  let key =
    name === null ? g.registered(expression(g, member.key as Node)) : g.keyMark(member) + g.text(member.key);
  if (member.type === 'MethodDefinition') {
    if (name === null) key = `[${key}]`;
    const kind = member.kind === 'get' || member.kind === 'set' ? `${member.kind} ` : '';
    const start = member.static ? afterWord(g, member.start) : member.start;
    const span = { start, end: member.end };
    const isConstructor = member.kind === 'constructor';
    const ownClass = isConstructor && about.isChild ? about.own : null;
    const { c, o } = functionExpression(g, member.value, { head: isStatic + kind, key, span, ownClass });
    if (isConstructor) about.facts.constructorSite = -Number(o);
    return c;
  }
  let nameCode = '';
  if (name === null) {
    nameCode = g.unique();
    g.fn.keep(nameCode);
    // The engine takes this place for static fields, whose values are calculated after all names.
    key = `[${g.at(member.key)}${nameCode}=${g.h}.key(${key})]`;
  } else nameCode = quote(name);
  const decision = member.static ? g.decision : `${g.h}.maker(this,${nameOf(about.own)})`;
  const thisCode = member.static ? String(-about.site) : `${g.h}.made(this,${nameOf(about.own)})`;
  return `${isStatic}${key}=${initializer(g, { member, name, nameCode, thisCode, decision })};`;
}

/** Position of the first token behind the word at `start`. */
const afterWord = (g: Generator, start: number): number => {
  const pattern = /[\w\\{}]+(?:\s|\/\*[^]*?\*\/|\/\/.*)*/y;
  pattern.lastIndex = start;
  return start + (pattern.exec(g.source)?.[0].length ?? 0);
};

const callStateFor = (g: Generator, fn: FunctionContext): string =>
  fn.usesCallState ? `var ${g.prefix}native=${g.h}.native,${g.prefix}entry=${g.prefix}d0;` : '';

interface Field {
  member: acorn.PropertyDefinition;
  /** Null when it is calculated. */
  name: string | null;
  nameCode: string;
  thisCode: string;
  decision: string;
}

/** Code for the value of a field. */
function initializer(g: Generator, { member, name, nameCode, thisCode, decision }: Field): string {
  const s = g.site(SiteKind.MemberWrite, member, name === null ? {} : { t: name });
  const { value } = member;
  const stored = (key: string, { c, o }: Code): string =>
    `${g.h}.field(${s},${decision},this,${key},${c},${o})`;
  if (!value) {
    const none = -g.site(SiteKind.Declaration, member.key, { t: g.text(member.key), v: { u: 1 } });
    return stored(nameCode, { c: 'void 0', o: String(none) });
  }
  const fn = new FunctionContext('initializer', g.prefix);
  fn.thisCode = thisCode;
  return g.inFunction(fn, decision, () => {
    const [count, code] = g.arm(value, undefined, () => expression(g, value));
    let { c } = code;
    if (isAnonymousFunction(value))
      c =
        name === null ? `{[${nameCode}]:${c}}[${nameCode}]` : withName(staticKey(member as Keyed)!, value, c);
    const result = stored(nameCode, { ...code, c });
    // Functions that run later cannot ask for it any more.
    const names = fn.usesThis ? [`${g.prefix}this=${thisCode}`, ...fn.names] : fn.names;
    if (names.length === 0) return `(${count},${result})`;
    const wrapper = quote(FIELD_WRAPPER);
    return `({${wrapper}:()=>{${declareLocals(names)}return ${count},${result}}})[${wrapper}]()`;
  });
}
