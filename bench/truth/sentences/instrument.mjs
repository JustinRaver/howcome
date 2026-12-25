// Rewrites a program so that it tells what it does. This is made apart from `src/instrument`: it only knows the
// syntax that `generate.mjs` uses, and it keeps the order of evaluation by plain calls of the functions of `watch.cjs`.
import * as acorn from 'acorn';

const isFunction = (node) => /^(Function|ArrowFunction)/.test(node.type);
/** The generator gives such names to what several calls change in turns. */
const isShared = (text) => /^shared\d+(\.n)?$/.test(text);
const isAnonymous = (node) =>
  (isFunction(node) && !node.id) ||
  (node.type === 'ClassExpression' && !node.id) ||
  node.type === 'ClassExpression';

export function instrument(source, name) {
  const program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  const text = (node) => source.slice(node.start, node.end);
  const at = (node) => `'${node.start}:${node.end}'`;
  const quoted = (value) => JSON.stringify(value);

  /** The text of a node whose children are replaced. */
  function around(node) {
    const parts = [];
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type') continue;
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === 'string')
          parts.push([child.start, child.end, go(child, node, key)]);
    }
    // `{ a }` has the same node as key and as value.
    const seen = new Set();
    let result = '';
    let from = node.start;
    for (const [start, end, code] of parts.sort(([x], [y]) => x - y)) {
      if (seen.has(start)) continue;
      seen.add(start);
      result += source.slice(from, start) + code;
      from = end;
    }
    return result + source.slice(from, node.end);
  }

  /** How an answer writes an argument that is code: a function without a name, or a name of the language. */
  const written = (nodes) => {
    const texts = nodes.map((node) => {
      const isCode = isAnonymous(node) || (node.type === 'Identifier' && /^[A-Z]|^parse/.test(node.name));
      const code = text(node).replace(/\s+/g, ' ');
      return isCode ? (code.length > 24 ? `${code.slice(0, 23)}…` : code) : null;
    });
    return texts.some(Boolean) ? quoted(texts) : 'null';
  };
  const list = (nodes) => `[${nodes.map((node) => go(node)).join(', ')}]`;
  const keyOf = (node) => (node.computed ? go(node.property) : quoted(node.property.name));

  /** A value in front of a name: a wrapped function would lose the name that it gets from there. */
  const named = (node, target) =>
    isAnonymous(node) ? go(node) : `__o.value(${at(target)}, 'assign', ${go(node)})`;

  /** What a store has to say besides the value; the value of the assignment follows. */
  const store = (node, target) => {
    const right = node.right ? text(node.right) : '';
    // Something is calculated with the version that was read before.
    const usesIt =
      node.type === 'UpdateExpression' ||
      node.operator !== '=' ||
      /(shared\S*|before) \+|\$\{shared|^sum$/.test(right);
    const line = source.slice(0, node.start).split('\n').length;
    return `__o.store(__f, ${at(node)}, __v_${target.split('.')[0]}, ${line}, ${usesIt}`;
  };

  function parameters(node) {
    const own = node.params.map((param, i) => {
      const isRest = param.type === 'RestElement';
      const id = isRest ? param.argument : param.type === 'AssignmentPattern' ? param.left : param;
      if (id.type !== 'Identifier') return '';
      return `[${at(param)}, ${at(id)}, ${i}, ${isRest}, ${param.type === 'AssignmentPattern'}, ${id.name}]`;
    });
    const passed = node.type === 'ArrowFunctionExpression' ? 'null' : 'arguments';
    return `__o.parameters(${passed}, [${own.filter(Boolean).join(', ')}])`;
  }

  function fn(node) {
    const head = source.slice(node.start, node.params[0]?.start ?? node.body.start);
    const params = node.params.map((param) => around(param)).join(', ');
    const middle = node.params.length ? source.slice(node.params.at(-1).end, node.body.start) : '';
    // Functions that work for the same task have the same map.
    const isShared = node.params.some((param) => param.type === 'Identifier' && param.name === 'own');
    const frame = isShared ? '__o.frameOf(own)' : 'new Map()';
    const body =
      node.body.type === 'BlockStatement'
        ? `{ const __f = ${frame}; ${parameters(node)}; ${node.body.body.map((child) => go(child, node.body)).join('\n')} }`
        : `(${parameters(node)}, __o.value(${at(node.body)}, 'return', ${go(node.body)}))`;
    return head + params + middle + body;
  }

  const JUMPS = /^(Break|Continue|Return)Statement$/;
  /** `user`, `this` or `user.id`, which can be read once more without any effect. */
  const isPath = (node) =>
    node.type === 'Identifier' ||
    node.type === 'ThisExpression' ||
    (node.type === 'MemberExpression' && !node.computed && isPath(node.object));
  /**
   * What some statements would change, for the claim that they did not. `changed` are the variables that they have
   * set before, whose values at the decision say nothing.
   */
  function targets(statements, changed = new Set()) {
    const isKnown = (node) =>
      node.type === 'Literal' || (isPath(node) && !changed.has(text(node).split('.')[0]));
    return statements.flatMap((node) => {
      if (!node) return [];
      if (node.type === 'BlockStatement') return targets(node.body, changed);
      if (node.type === 'IfStatement') return targets([node.consequent, node.alternate], changed);
      if (node.type !== 'ExpressionStatement') return [];
      const { expression } = node;
      const target = expression.type === 'LogicalExpression' ? expression.right : expression;
      if (target.type === 'AssignmentExpression') {
        const { left } = target;
        if (left.type === 'Identifier') {
          changed.add(left.name);
          return `{ name: '${left.name}' }`;
        }
        if (left.type !== 'MemberExpression' || !isKnown(left.object)) return [];
        if (left.computed && !isKnown(left.property)) return [];
        const name = left.computed ? text(left.property) : quoted(left.property.name);
        return `{ name: String(${name}), object: ${text(left.object)} }`;
      }
      if (target.type !== 'CallExpression' || target.callee.type !== 'MemberExpression') return [];
      const { object } = target.callee;
      if (!isKnown(object)) return [];
      const name = object.type === 'MemberExpression' ? object.property.name : text(object);
      return `{ name: '${name}', contents: ${text(object)} }`;
    });
  }
  /** The statements that do not run when one arm of a decision runs. */
  function skippedBy(arm, other, rest) {
    const last = arm?.type === 'BlockStatement' ? arm.body.at(-1) : arm;
    return targets([other, ...(last && JUMPS.test(last.type) ? rest : [])]);
  }

  function call(node) {
    const { callee } = node;
    if (callee.type === 'Super' || node.arguments.some((one) => one.type === 'SpreadElement'))
      return around(node);
    const where = `${at(node)}, ${quoted(text(callee))}, ${quoted(text(node))}, ${written(node.arguments)}`;
    if (callee.type !== 'MemberExpression')
      return `__o.call(${where}, ${go(callee)}, ${list(node.arguments)})`;
    if (callee.object.type === 'Super') return around(node);
    return `__o.method(${where}, ${at(callee)}, ${go(callee.object)}, ${keyOf(callee)}, () => ${list(node.arguments)})`;
  }

  let temporaries = 0;
  /** An optional chain: what follows a `?.` goes into a function that only runs when there is a value. */
  function chain(node, rest = (code) => code) {
    const guarded = (code, then) => {
      const name = `__t${++temporaries}`;
      return `__o.chain(${at(node)}, ${code}, (${name}) => ${then(name)})`;
    };
    if (node.type === 'MemberExpression')
      return chain(node.object, (base) => {
        const get = (from) => rest(`__o.get(${at(node)}, ${from}, ${keyOf(node)}, ${quoted(text(node))})`);
        return node.optional ? guarded(base, get) : get(base);
      });
    if (node.type !== 'CallExpression') return rest(go(node));
    const { callee } = node;
    const where = `${at(node)}, ${quoted(text(callee))}, ${quoted(text(node))}, ${written(node.arguments)}`;
    const invoke = (fn, self) =>
      node.optional
        ? guarded(fn, (name) => rest(`__o.on(${where}, ${self}, ${name}, ${list(node.arguments)})`))
        : rest(`__o.on(${where}, ${self}, ${fn}, ${list(node.arguments)})`);
    if (callee.type !== 'MemberExpression') return chain(callee, (fn) => invoke(fn, 'undefined'));
    return chain(callee.object, (base) => {
      const self = `__t${++temporaries}`;
      const member = `__o.get(${at(callee)}, ${self}, ${keyOf(callee)}, ${quoted(text(callee))}, true)`;
      return callee.optional
        ? `__o.chain(${at(callee)}, ${base}, (${self}) => ${invoke(member, self)})`
        : `((${self}) => ${invoke(member, self)})(${base})`;
    });
  }

  function go(node, parent, key) {
    switch (node.type) {
      case 'Identifier':
        return isShared(text(node)) ? `__o.seen(__f, __v_${node.name}, ${node.name})` : text(node);
      case 'Literal':
        return text(node);
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return fn(node);
      case 'MethodDefinition':
      case 'Property':
        if (
          node.method ||
          node.kind === 'get' ||
          node.kind === 'set' ||
          node.kind === 'method' ||
          node.kind === 'constructor'
        )
          return source.slice(node.start, node.value.start) + fn(node.value);
        return around(node);
      case 'VariableDeclarator':
        if (!node.init || node.id.type !== 'Identifier') return around(node);
        if (isShared(node.id.name)) {
          const { name: own } = node.id;
          const line = source.slice(0, node.start).split('\n').length;
          const first = node.init.type === 'ObjectExpression' ? `${own}.n` : own;
          return `${own} = ${named(node.init, node.id)}, __v_${own} = __o.versions(__f, ${line}, ${first})`;
        }
        return `${node.id.name} = ${named(node.init, node.id)}`;
      case 'AssignmentExpression':
        return assignment(node);
      case 'MemberExpression':
        if (node.object.type === 'Super') return around(node);
        if (isShared(text(node))) {
          const { name: own } = node.object;
          return `__o.seen(__f, __v_${own}, __o.get(${at(node)}, ${own}, 'n', ${quoted(text(node))}))`;
        }
        return `__o.get(${at(node)}, ${go(node.object)}, ${keyOf(node)}, ${quoted(text(node))})`;
      case 'ChainExpression':
        return `(${chain(node.expression)})`;
      case 'CallExpression':
        return call(node);
      case 'NewExpression':
        return `__o.make(${at(node)}, ${quoted(text(node.callee))}, ${quoted(text(node))}, ${written(node.arguments)}, ${go(node.callee)}, ${list(node.arguments)})`;
      case 'BinaryExpression':
        return `__o.binary(${at(node)}, '${node.operator}', ${go(node.left)}, ${go(node.right)})`;
      case 'LogicalExpression':
        return `__o.joined(${at(node)}, (__o.value(${at(node)}, 'logical', ${go(node.left)}) ${node.operator} (__o.right(${at(node)}), ${go(node.right)})))`;
      case 'ConditionalExpression':
        return `(__o.value(${at(node)}, 'test', ${go(node.test)}) ? ${go(node.consequent)} : ${go(node.alternate)})`;
      case 'UnaryExpression':
        if (node.operator === 'delete') {
          const { argument } = node;
          return `__o.remove(${at(node)}, ${go(argument.object)}, ${keyOf(argument)})`;
        }
        return `__o.unary(${at(node)}, '${node.operator}', ${go(node.argument)})`;
      case 'UpdateExpression':
        if (isShared(text(node.argument))) {
          const target = text(node.argument);
          const seen = `__o.seen(__f, __v_${target.split('.')[0]}, ${target})`;
          const note = `__o.update(${at(node)}, '${node.operator}', ${target})`;
          return `(${seen}, ${note}, ${text(node)}, ${store(node, target)}, ${target}))`;
        }
        if (node.argument.type !== 'Identifier') return around(node);
        return `(__o.update(${at(node)}, '${node.operator}', ${node.argument.name}), __o.changed({ name: '${node.argument.name}' }), ${text(node)})`;
      case 'AwaitExpression':
        return `(await __o.wait(${at(node)}, ${go(node.argument)}))`;
      case 'TemplateLiteral':
        return `__o.value(${at(node)}, 'text', ${around(node)})`;
      case 'ReturnStatement':
        if (!node.argument) return text(node);
        return `return __o.value(${at(node)}, 'return', ${go(node.argument)});`;
      case 'ThrowStatement':
        return `throw __o.value(${at(node)}, 'throw', ${go(node.argument)});`;
      case 'IfStatement': {
        const list = parent?.type === 'BlockStatement' ? parent.body : [];
        const rest = list.slice(list.indexOf(node) + 1);
        const { consequent, alternate } = node;
        const [yes, no] = [skippedBy(alternate, consequent, rest), skippedBy(consequent, alternate, rest)];
        const skipped = `() => [[${yes}], [${no}]]`;
        const other = node.alternate ? ` else ${go(node.alternate)}` : '';
        return `if (__o.decide(${at(node)}, ${go(node.test)}, ${skipped})) ${go(node.consequent)}${other}`;
      }
      case 'WhileStatement':
        return `{ const __l = __o.loop(); while (__o.round(${at(node)}, __l, ${go(node.test)})) ${go(node.body)} }`;
      case 'SwitchStatement': {
        const cases = node.cases.map((one) => {
          const body = one.consequent.map((child) => go(child)).join('\n');
          return one.test
            ? `case __o.compare(${at(one.test)}, ${go(one.test)}, __s): ${body}`
            : `default: ${body}`;
        });
        return `{ const __s = __o.value(${at(node)}, 'switch', ${go(node.discriminant)}); switch (__s) { ${cases.join('\n')} } }`;
      }
      case 'ForStatement': {
        const test = node.test ? `__o.round(${at(node)}, __l, ${go(node.test)})` : '';
        const part = (one) => (one ? go(one) : '');
        const head = `${part(node.init).replace(/;$/, '')}; ${test}; ${part(node.update)}`;
        return `{ const __l = __o.loop(); for (${head}) ${go(node.body)} }`;
      }
      case 'ForOfStatement': {
        const head = source.slice(node.start, node.right.start);
        return `${head}__o.items(${at(node)}, ${go(node.right)}, ${quoted(text(node.right))})) ${go(node.body)}`;
      }
      case 'ForInStatement':
        return `for (${text(node.left)} in ${go(node.right)}) ${go(node.body)}`;
      case 'CatchClause': {
        if (node.param?.type !== 'Identifier') return around(node);
        const body = node.body.body.map((child) => go(child)).join('\n');
        return `catch (${node.param.name}) { __o.value(${at(node)}, 'catch', ${node.param.name}); ${body} }`;
      }
      case 'ExpressionStatement':
        if (node.directive) return text(node);
        return `${go(node.expression)};`;
      case 'ObjectPattern':
      case 'ArrayPattern':
        return key === 'left' && parent.type !== 'AssignmentPattern' ? text(node) : around(node);
      default:
        return around(node);
    }
  }

  function assignment(node) {
    const { left, right, operator } = node;
    if (isShared(text(left))) {
      const value =
        operator === '=' ? go(right) : `__o.binary(${at(node)}, '${operator[0]}', ${go(left)}, ${go(right)})`;
      const stored = `${store(node, text(left))}, ${value})`;
      if (left.type === 'MemberExpression')
        return `__o.set(${at(node)}, ${left.object.name}, 'n', ${stored})`;
      return `(${left.name} = ${operator === '=' ? `__o.value(${at(node)}, 'assign', ${stored})` : stored})`;
    }
    if (left.type === 'Identifier') {
      const noted = `__o.changed({ name: '${left.name}' }), ${left.name}`;
      if (operator === '=') return `(${left.name} = ${named(right, node)}, ${noted})`;
      if (/^[-+*/%]=$/.test(operator))
        return `(${left.name} = __o.binary(${at(node)}, '${operator[0]}', ${left.name}, ${go(right)}), ${noted})`;
      return around(node);
    }
    if (left.type !== 'MemberExpression' || left.object.type === 'Super' || operator !== '=')
      return text(left) + source.slice(left.end, right.start) + go(right);
    return `__o.set(${at(node)}, ${go(left.object)}, ${keyOf(left)}, ${go(right)})`;
  }

  const body = program.body.map((node) => go(node)).join('\n');
  return `const __o = globalThis.__watch('${name}'); const __f = new Map();\n${body}\n`;
}
