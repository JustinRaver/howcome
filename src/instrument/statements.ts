import type * as acorn from 'acorn';
import { writeVariable } from './assignments.js';
import type { Code, Generator } from './context.js';
import { discard, expression, mapToLast, startingAt, withName } from './expressions.js';
import { classExpression, functionExpression, replacedFunction, returned, verbatim } from './functions.js';
import { asDeclarators, patternSteps } from './patterns.js';
import { type Node, patternNames, type Scope } from './scope.js';
import { MarkKind, SiteKind } from './sites.js';
import { iterableText, printLikeV8 } from './text.js';

const { stringify } = JSON;

/** A statement list. `scope` is the scope whose functions may need a shadow at the start of the list. */
export function statements(g: Generator, body: readonly Node[], scope?: Scope): string {
  let code = '';
  if (scope && !scope.isFunction) {
    const replaced = [...scope.names.values()].flatMap((binding) => replacedFunction(g, binding));
    if (replaced.length) code += `let ${replaced.join()};`;
  }
  for (const node of body) code += statement(g, node);
  return code;
}

export function statement(g: Generator, node: Node, labels = ''): string {
  const count = isCounted(node) ? `${g.mark(MarkKind.Statement, node)};` : '';
  if (g.analysis.leftAlone.has(node) && node.type !== 'FunctionDeclaration')
    return `${count}${verbatim(g, node)};${g.h}.unseen();`;
  return g.fn.scoped(() => count + g.at(node) + translate(g, node, labels));
}

/** Blocks and labels run exactly when what is in them does; functions and imports are there from the start. */
function isCounted(node: Node): boolean {
  switch (node.type) {
    case 'BlockStatement':
    case 'LabeledStatement':
    case 'EmptyStatement':
    case 'FunctionDeclaration':
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
      return false;
    case 'ExpressionStatement':
      return node.directive === undefined;
    case 'ExportNamedDeclaration':
      return !!node.declaration && node.declaration.type !== 'FunctionDeclaration';
    case 'ExportDefaultDeclaration':
      return node.declaration.type !== 'FunctionDeclaration';
    default:
      return true;
  }
}

/** Code that makes the statements after `node` depend on the decision `inner`, when `node` can jump away. */
const rejoin = (g: Generator, node: Node, inner: string): string =>
  g.canJump(node) ? `${g.decision}=${inner};` : '';

function translate(g: Generator, node: Node, labels: string): string {
  const { h } = g;
  switch (node.type) {
    case 'ExpressionStatement':
      if (node.directive !== undefined) return `${node.directive === 'use strict' ? '"use strict"' : '""'};`;
      return `${guarded(discard(g, startingAt(g, node.start, node.expression)))};`;
    case 'VariableDeclaration':
      return usingShadows(g, node) + variables(g, node);
    case 'FunctionDeclaration':
      return functionExpression(g, node).c;
    case 'ClassDeclaration':
      return classDeclaration(g, node);
    case 'ReturnStatement':
      return returnStatement(g, node);
    case 'ThrowStatement': {
      const s = g.site(SiteKind.Throw, node);
      const value = g.operands(expression(g, startingAt(g, node.start, node.argument)));
      return `throw ${h}.thrown(${s},${g.decision},${value});`;
    }
    case 'BlockStatement':
      return `${labels}{${statements(g, node.body, g.analysis.scopes.get(node))}}`;
    case 'IfStatement': {
      const s = g.site(SiteKind.If, node);
      const test = expression(g, startingAt(g, node.start, node.test));
      const d = g.fn.decision();
      const [yes, no] = g.under(d, () => [
        statement(g, node.consequent),
        node.alternate ? statement(g, node.alternate) : '',
      ]);
      const branch = `if((${d}=${h}.test(${s},${g.decision},${g.operands(test)}),${h}.t)){${yes}}`;
      return `${labels}{${branch}${no && `else{${no}}`}${rejoin(g, node, d)}}`;
    }
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'ForStatement':
      return loop(g, node, labels);
    case 'ForInStatement':
    case 'ForOfStatement':
      return iteration(g, node, labels);
    case 'SwitchStatement':
      return switchStatement(g, node, labels);
    case 'TryStatement':
      return labels + tryStatement(g, node);
    case 'LabeledStatement':
      return statement(g, node.body, `${labels}${node.label.name}:`);
    case 'BreakStatement':
      return `break${node.label ? ` ${node.label.name}` : ''};`;
    case 'ContinueStatement':
      return `continue${node.label ? ` ${node.label.name}` : ''};`;
    case 'EmptyStatement':
      return `${labels};`;
    case 'DebuggerStatement':
      return 'debugger;';
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
      return `${g.text(node)};`;
    case 'ExportNamedDeclaration':
      return exportNamed(g, node);
    case 'ExportDefaultDeclaration':
      return exportDefault(g, node);
    default:
      throw new Error(`Unexpected ${node.type}`);
  }
}

/** An expression statement must not start like a declaration. */
const guarded = (code: string): string => `(${code})`;

function classDeclaration(
  g: Generator,
  node: acorn.ClassDeclaration | acorn.AnonymousClassDeclaration,
): string {
  const code = classExpression(g, node as acorn.Class).statement;
  const binding = node.id ? g.analysis.scopes.get(node as Node)?.parent?.lookup(node.id.name) : null;
  if (!binding || g.staticOrigin(binding)) return code;
  const s = g.site(SiteKind.Class, node, { t: binding.name });
  return `${code}let ${g.shadow(binding.name)}=${-s};`;
}

/** Declares the shadows of `using` variables, which cannot be part of the `using` declaration itself. */
function usingShadows(g: Generator, node: Node | null | undefined): string {
  if (node?.type !== 'VariableDeclaration' || !node.kind.endsWith('using')) return '';
  const names = node.declarations.map(({ id }) => g.shadow((id as acorn.Identifier).name));
  return `let ${names.join()};`;
}

function variables(g: Generator, node: acorn.VariableDeclaration, terminated = true): string {
  const end = terminated ? ';' : '';
  if (node.kind === 'using' || node.kind === 'await using') {
    const declarators = node.declarations
      .map(({ id, init }) => {
        const { name } = id as acorn.Identifier;
        const code = expression(g, init!);
        const s = g.site(SiteKind.Assign, id, { t: name });
        const kept = g.fn.temporary();
        const note = `${g.shadow(name)}=${g.h}.assign(${s},${g.decision},${kept}=${withName(name, init!, code.c)},${code.o})`;
        return `${g.at(id)}${name}=(${note},${kept})`;
      })
      .join();
    return `${node.kind} ${declarators}${end}`;
  }
  const parts: string[] = [];
  for (const { id, init } of node.declarations) {
    if (init) startingAt(g, init.start, init);
    if (id.type !== 'Identifier') {
      parts.push(asDeclarators(g, patternSteps(g, id, expression(g, init!), 'declare', { node: init! })));
      continue;
    }
    const binding = g.binding(id)!;
    const name = g.at(id) + id.name;
    if (!init) {
      parts.push(name);
      if (node.kind !== 'var') {
        parts[parts.length - 1] +=
          `,${g.shadow(id.name)}=${-g.site(SiteKind.Declaration, id, { t: id.name, v: { u: 1 } })}`;
      }
      continue;
    }
    const code = expression(g, init);
    if (g.staticOrigin(binding)) {
      parts.push(`${name}=${code.c}`);
      continue;
    }
    const s = g.site(SiteKind.Assign, id, { t: id.name });
    const origin = `${g.h}.assign(${s},${g.decision},${id.name},${code.o})`;
    parts.push(`${name}=${code.c},${g.declarator(id, origin)}`);
  }
  return `${node.kind} ${parts.join()}${end}`;
}

function returnStatement(g: Generator, node: acorn.ReturnStatement): string {
  const s = g.site(SiteKind.Return, node);
  const value: Code = node.argument
    ? expression(g, startingAt(g, node.start, node.argument))
    : { c: 'void 0', o: '0' };
  const result = returned(g, s, value);
  // An async generator awaits the operand of `return x`, but not a plain `return`.
  if (!node.argument && g.fn.isAsync && g.fn.isGenerator) return `{${result};return;}`;
  if (g.fn.finalizers === 0) return `return ${result};`;
  g.fn.usesReturnOrigin = true;
  const t = g.fn.temporary();
  return `return (${t}=${result},${g.prefix}ret=${g.register},${t});`;
}

/** Code that a jump in front of it can skip. */
const counted = (g: Generator, node: Node, generate: () => string): string =>
  g.nested(() => `(${g.mark(MarkKind.Part, node)},${generate()})`);

function loop(
  g: Generator,
  node: acorn.WhileStatement | acorn.DoWhileStatement | acorn.ForStatement,
  labels: string,
): string {
  const { h } = g;
  const d = g.fn.decision();
  const init =
    node.type === 'ForStatement' && node.init
      ? node.init.type === 'VariableDeclaration'
        ? variables(g, node.init, false)
        : discard(g, node.init)
      : '';
  const condition = (test: Node): string => {
    const s = g.site(SiteKind.Loop, node);
    const code = () => `(${d}=${h}.test(${s},${d},${g.operands(expression(g, test))}),${h}.t)`;
    return node.type === 'DoWhileStatement' ? counted(g, test, code) : code();
  };
  const isEndless = !node.test || node.test.type === 'Literal';
  const alive = isEndless ? `${h}.alive();` : '';
  const code = g.under(d, () => {
    if (node.type === 'DoWhileStatement') {
      const body = alive + g.fn.round(() => statement(g, node.body));
      return `do{${body}}while(${condition(node.test)});`;
    }
    const test = node.test ? condition(node.test) : '';
    if (node.type === 'WhileStatement') {
      return `while(${test}){${alive}${g.fn.round(() => statement(g, node.body))}}`;
    }
    const update = node.update ? counted(g, node.update, () => discard(g, node.update!)) : '';
    return `for(${init};${test};${update}){${alive}${g.fn.round(() => statement(g, node.body))}}`;
  });
  return `{${usingShadows(g, node.type === 'ForStatement' ? node.init : null)}${d}=${g.decision};${labels}${code}${rejoin(g, node, d)}}`;
}

function iteration(g: Generator, node: acorn.ForInStatement | acorn.ForOfStatement, labels: string): string {
  const { h } = g;
  const d = g.fn.decision();
  const item = g.unique();
  const right = expression(g, node.right);
  const isIn = node.type === 'ForInStatement';
  const isAwait = !isIn && node.await;
  const s = g.site(isIn ? SiteKind.ForIn : SiteKind.ForOf, node);
  let head: string;
  let value: Code;
  let round: string;
  if (isIn) {
    const object = g.fn.temporary();
    const origin = g.fn.temporary();
    head = `const ${item} in (${object}=${right.c},${origin}=${right.o},${h}.keysOf(${s},${g.decision},${object},${origin}))`;
    round = `${h}.eachKey(${s},${g.decision},${item},${origin})`;
    value = { c: item, o: d };
  } else {
    if (isAwait) {
      const { right: from } = node;
      const isCall = from.type === 'CallExpression';
      const text = stringify(printLikeV8(from) + (isCall ? ' is not a function or its return value' : ''));
      const list = g.fn.temporary();
      const origin = g.fn.temporary();
      const items = `${list}=${mapToLast(g, from)}${h}.eachAsync(${s},${g.decision},${right.c},${origin}=${right.o},${text})`;
      head = `const ${item} of ${items}`;
      round = `${h}.asyncItem(${s},${g.decision},${list},${origin},${item})`;
      value = { c: item, o: d };
    } else {
      const text = stringify(iterableText(node.right));
      head = `const ${item} of ${mapToLast(g, node.right)}${h}.each(${s},${g.decision},${g.operands(right)},${text})`;
      round = `${item}.o`;
      value = { c: `${item}.v`, o: d };
    }
  }
  const { left } = node;
  const bind = g.under(d, () => {
    if (left.type !== 'VariableDeclaration') {
      if (left.type === 'Identifier') return `${writeVariable(g, left, value, left, false).c};`;
      return `${patternSteps(g, left as Node, value, 'assign', null)
        .map(([, step]) => step)
        .join()};`;
    }
    const id = left.declarations[0]!.id;
    if (id.type === 'Identifier') {
      const shadow = g.declarator(id, value.o);
      if (left.kind === 'using' || left.kind === 'await using') {
        return `${left.kind} ${g.at(id)}${id.name}=${value.c};const ${shadow};`;
      }
      return `${left.kind} ${g.at(id)}${id.name}=${value.c},${shadow};`;
    }
    return `${left.kind} ${asDeclarators(g, patternSteps(g, id, value, 'declare', { text: '.for' }))};`;
  });
  // The next round only starts because this one did not end the loop.
  const start = `${d}=${g.canEndLoop(node.body) ? `${h}.roundAfter(${round},${d})` : round};`;
  const body = g.under(d, () => g.fn.round(() => statement(g, node.body)));
  const loopCode = `${labels}for${isAwait ? ' await' : ''}(${head}){${start}${bind}{${body}}}`;
  return `{${d}=${g.decision};${loopCode}${rejoin(g, node, d)}}`;
}

function switchStatement(g: Generator, node: acorn.SwitchStatement, labels: string): string {
  const { h } = g;
  const value = g.fn.temporary();
  const origin = g.fn.temporary();
  const d = g.fn.decision();
  const s = g.site(SiteKind.Switch, node);
  const subject = expression(g, node.discriminant);
  const scope = g.analysis.scopes.get(node);
  const cases = g.under(d, () =>
    node.cases
      .map((c) => {
        const entered = g.mark(MarkKind.Statement, c);
        let head = 'default:';
        if (c.test) {
          const site = g.site(SiteKind.Case, c.test);
          const test = () => g.operands(expression(g, c.test!));
          const matches = () => `${d}=${h}.matches(${site},${d},${value},${origin},${test()}),${h}.v`;
          head = `case ${counted(g, c.test, matches)}:`;
        }
        return `${head}${entered};${statements(g, c.consequent)}`;
      })
      .join(''),
  );
  const replaced = scope ? [...scope.names.values()].flatMap((binding) => replacedFunction(g, binding)) : [];
  // A `let` in front of the switch is visible in every case, unlike one inside the first case.
  const shadows = replaced.length ? `let ${replaced.join()};` : '';
  const head = `(${value}=${subject.c},${origin}=${subject.o},${d}=${h}.switched(${s},${g.decision},${value},${origin}),${value})`;
  return `{${shadows}${labels}switch(${head}){${cases}}${rejoin(g, node, d)}}`;
}

function tryStatement(g: Generator, node: acorn.TryStatement): string {
  const { h } = g;
  if (node.finalizer) g.fn.finalizers++;
  const block = statement(g, node.block);
  let handler = '';
  if (node.handler) {
    g.fn.usesCallState = true;
    const clause = node.handler;
    const s = g.site(SiteKind.Catch, clause);
    const d = g.fn.decision();
    const running = g.fn.refreshesCallState ? `,${g.prefix}running` : '';
    const state = g.fn.kind === 'program' ? '0,0' : `${g.prefix}native,${g.prefix}entry${running}`;
    const error = clause.param?.type === 'Identifier' ? clause.param.name : g.unique();
    const caught = `${d}=${h}.caught(${s},${g.decision},${error},${state})`;
    handler = g.under(d, () => {
      let start = `${caught};`;
      if (clause.param?.type === 'Identifier') start = `let ${g.shadow(error)}=(${caught});`;
      else if (clause.param) {
        const isArray = clause.param.type === 'ArrayPattern';
        const steps = patternSteps(
          g,
          clause.param,
          { c: error, o: d },
          'declare',
          isArray ? null : { text: '.catch' },
        );
        start += `let ${asDeclarators(g, steps)};`;
      }
      return `catch(${error}){${start}${statement(g, clause.body)}}`;
    });
  }
  if (node.finalizer) g.fn.finalizers--;
  if (!node.finalizer) return `try${block}${handler}`;
  const restore = g.fn.usesReturnOrigin ? `${g.register}=${g.prefix}ret;` : '';
  return `try${block}${handler}finally{${statement(g, node.finalizer)}${restore}}`;
}

function exportNamed(g: Generator, node: acorn.ExportNamedDeclaration): string {
  const { declaration } = node;
  if (!declaration) return `${g.text(node)};`;
  if (declaration.type === 'ClassDeclaration') return `export ${classDeclaration(g, declaration)}`;
  if (declaration.type !== 'VariableDeclaration') return `export ${functionExpression(g, declaration).c}`;
  // Exporting the declaration itself would export the shadow variables too.
  const names = declaration.declarations.flatMap(({ id }) => [...patternNames(id)].map((n) => n.name));
  return `${variables(g, declaration)}export{${names.join()}};`;
}

function exportDefault(g: Generator, node: acorn.ExportDefaultDeclaration): string {
  const { declaration } = node;
  if (declaration.type === 'FunctionDeclaration') {
    return `export default ${functionExpression(g, declaration as acorn.FunctionDeclaration).c}`;
  }
  if (declaration.type === 'ClassDeclaration') {
    return `export default ${classDeclaration(g, declaration)}`;
  }
  const code = expression(g, declaration as Node);
  if (/^-\d+$/.test(code.o)) {
    g.defaultOrigin = code.o;
    return `export default (${code.c});`;
  }
  return `export default ${g.h}.exportDefault(${g.moduleIndex},${g.operands(code)});`;
}
