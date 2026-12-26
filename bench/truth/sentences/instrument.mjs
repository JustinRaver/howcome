// Rewrites a program so that it tells what it does. This is made apart from `src/instrument`: it only knows the
// syntax that `generate.mjs` uses, and it keeps the order of evaluation by plain calls of the functions of `watch.cjs`.
// In the new text, `__w` is the program and `__o` is the running call of a function.
import * as acorn from 'acorn';

const isFunction = (node) => /^(Function|ArrowFunction)/.test(node.type);
const childrenOf = (node) =>
  Object.values(node)
    .flat()
    .filter((child) => typeof child?.type === 'string');
/** The names in a pattern such as `{ a, b: [c = 1] }`. */
const namesIn = (pattern) => {
  if (pattern.type === 'Identifier') return [pattern.name];
  if (pattern.type === 'Property') return namesIn(pattern.value);
  if (pattern.type === 'AssignmentPattern') return namesIn(pattern.left);
  return /Pattern$|^RestElement$/.test(pattern.type) ? childrenOf(pattern).flatMap(namesIn) : [];
};
const waits = (node) =>
  node.type === 'AwaitExpression' || (!isFunction(node) && childrenOf(node).some((child) => waits(child)));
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

  /**
   * The variables that get another value. Next to each declaration stands `__s_name`, a number of its own for each
   * time that the declaration runs. So the language itself tells which one of several variables a function sees.
   */
  const changing = new Set();
  const inPatterns = new WeakSet();
  (function find(node, isInPattern) {
    if (isInPattern) inPatterns.add(node);
    const target = { AssignmentExpression: 'left', UpdateExpression: 'argument' }[node.type];
    if (target && node[target].type === 'Identifier' && !isShared(node[target].name))
      changing.add(node[target].name);
    if (/^For(Of|In)Statement$/.test(node.type) && node.left.type === 'Identifier')
      changing.add(node.left.name);
    for (const child of childrenOf(node)) find(child, isInPattern || /Pattern$/.test(node.type));
  })(program, false);
  const numbers = (patterns) =>
    patterns
      .flatMap(namesIn)
      .filter((name) => changing.has(name))
      .map((name) => `__s_${name} = __o.slot(${at(patterns[0])}, ${name})`);
  const declared = (patterns) =>
    patterns.flatMap((pattern) => numbers([pattern])).map((code) => `const ${code};`);
  const changed = (node, name) => `__o.changed(${at(node)}, '${name}', __s_${name}, ${name})`;
  const read = (name) => (changing.has(name) ? `(__o.use('${name}', __s_${name}), ${name})` : name);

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

  /**
   * For each argument the variable or the property that it stands for, and how an answer writes one that is code: a
   * function without a name, or a name of the language.
   */
  const written = (nodes) => {
    const all = nodes.map((node) => {
      const isCode =
        isAnonymous(node) || (node.type === 'Identifier' && /^(?!C\d)[A-Z]|^parse/.test(node.name));
      const code = text(node).replace(/\s+/g, ' ');
      const name = node.type === 'MemberExpression' && !node.computed ? node.property.name : node.name;
      return { name, code: isCode ? (code.length > 24 ? `${code.slice(0, 23)}…` : code) : undefined };
    });
    return all.some(({ name, code }) => name || code) ? quoted(all) : 'null';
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
        ? node.body.body.map((child) => go(child)).join('\n')
        : `return __o.value(${at(node.body)}, 'return', ${go(node.body)});`;
    const start = ['const __o = __w.enter();', `const __f = ${frame};`, ...declared(node.params)].join(' ');
    return `${head}${params}${middle}{ ${start} ${parameters(node)}; ${body} }`;
  }

  /** The body of a loop that declares or sets a variable for each round. */
  function rounds(node) {
    const { left, body } = node;
    if (left.type === 'Identifier') return `{ ${changed(node, left.name)}; ${go(body)} }`;
    const own = declared(left.declarations.map(({ id }) => id));
    return own.length ? `{ ${own.join(' ')} ${go(body)} }` : go(body);
  }

  function call(node) {
    const { callee } = node;
    if (callee.type === 'Super') {
      const given = `__o.before(${quoted(text(node))}, ${list(node.arguments)})`;
      return `(super(...${given}), __o.after(), this)`;
    }
    if (node.arguments.some((one) => one.type === 'SpreadElement')) return around(node);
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

  /** Whether `around` comes to a name that stands for its value. */
  const isValue = (node, parent, key) => {
    if (inPatterns.has(node)) return false;
    if (parent.type === 'Property') return key === 'value' && !parent.shorthand;
    return /^(Array|Sequence|Parenthesized)Expression$|^SpreadElement$|^TemplateLiteral$/.test(parent.type);
  };

  function go(node, parent, key) {
    switch (node.type) {
      case 'Identifier':
        if (isShared(text(node))) return `__o.seen(__f, __v_${node.name}, ${node.name})`;
        return !parent || isValue(node, parent, key) ? read(node.name) : text(node);
      case 'ArrayExpression':
      case 'ObjectExpression':
        return `__o.made(${at(node)}, ${around(node)})`;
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
        if (node.shorthand && changing.has(text(node)) && !inPatterns.has(node))
          return `${text(node)}: ${read(text(node))}`;
        return around(node);
      case 'VariableDeclarator': {
        const own = numbers([node.id]);
        if (!node.init || node.id.type !== 'Identifier') return [around(node), ...own].join(', ');
        if (isShared(node.id.name)) {
          const { name } = node.id;
          const line = source.slice(0, node.start).split('\n').length;
          const isProperty = node.init.type === 'ObjectExpression';
          const first = isProperty ? `${name}.n, null` : `${name}, '${name}'`;
          return `${name} = ${named(node.init, node.id)}, __v_${name} = __o.versions(__f, ${line}, ${first})`;
        }
        return [`${node.id.name} = ${named(node.init, node.id)}`, ...own].join(', ');
      }
      case 'AssignmentExpression':
        return assignment(node);
      case 'MemberExpression':
        if (node.object.type === 'Super' || node.property.type === 'PrivateIdentifier') return around(node);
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
        if (waits(node.right)) throw new Error(`not supported: ${text(node)}`);
        return `__o.logical(${at(node)}, '${node.operator}', ${go(node.left)}, () => ${rightOf(node)})`;
      case 'ConditionalExpression':
        return `(__o.decide(${at(node)}, ${go(node.test)}) ? ${go(node.consequent)} : ${go(node.alternate)})`;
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
        if (node.argument.type !== 'Identifier') return compound(node, node.argument);
        if (node.prefix) throw new Error(`not supported: ${text(node)}`);
        return `(__o.update(${at(node)}, '${node.operator}', ${read(node.argument.name)}), __o.first(${text(node)}, ${changed(node, node.argument.name)}))`;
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
        const other = node.alternate ? ` else ${go(node.alternate)}` : '';
        return `if (__o.decide(${at(node)}, ${go(node.test)})) ${go(node.consequent)}${other}`;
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
        return `${head}__o.items(${at(node)}, ${go(node.right)}, ${quoted(text(node.right))})) ${rounds(node)}`;
      }
      case 'ForInStatement':
        return `for (${text(node.left)} in ${go(node.right)}) ${rounds(node)}`;
      case 'CatchClause': {
        if (node.param?.type !== 'Identifier') return around(node);
        const body = node.body.body.map((child) => go(child)).join('\n');
        const own = declared([node.param]).join(' ');
        return `catch (${node.param.name}) { ${own} __o.value(${at(node)}, 'catch', ${node.param.name}); ${body} }`;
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

  /** An arrow function without braces cannot begin with those of an object. */
  const rightOf = (node) => `(${go(node.right)})`;

  /** `user.age += 1`, with the object and the key looked at only once. */
  function compound(node, target) {
    const { operator } = node;
    const old = `__o.get(${at(target)}, __a, __b, ${quoted(text(target))})`;
    const store = (value) => `__o.set(${at(node)}, ${quoted(text(target))}, __a, __b, ${value})`;
    // `user.age++` gives the old value, as a number.
    const code =
      node.type === 'UpdateExpression'
        ? `((__c) => __o.first(Number(__c), ${store(`__o.update(${at(node)}, '${operator}', __c)`)}))(${old})`
        : store(`__o.binary(${at(node)}, '${operator[0]}', ${old}, ${go(node.right)})`);
    return `((__a, __b) => ${code})(${go(target.object)}, ${keyOf(target)})`;
  }

  function assignment(node) {
    const { left, right, operator } = node;
    if (isShared(text(left))) {
      const value =
        operator === '=' ? go(right) : `__o.binary(${at(node)}, '${operator[0]}', ${go(left)}, ${go(right)})`;
      const stored = `${store(node, text(left))}, ${value})`;
      if (left.type === 'MemberExpression')
        return `__o.set(${at(node)}, ${quoted(text(left))}, ${left.object.name}, 'n', ${stored})`;
      return `(${left.name} = ${operator === '=' ? `__o.value(${at(node)}, 'assign', ${stored})` : stored})`;
    }
    if (left.type === 'Identifier') {
      const noted = `${changed(node, left.name)}, ${left.name}`;
      if (operator === '=') return `(${left.name} = ${named(right, node)}, ${noted})`;
      if (/^[-+*/%]=$/.test(operator))
        return `(${left.name} = __o.binary(${at(node)}, '${operator[0]}', ${read(left.name)}, ${go(right)}), ${noted})`;
      return around(node);
    }
    if (left.type !== 'MemberExpression' || left.object.type === 'Super')
      return text(left) + source.slice(left.end, right.start) + go(right);
    if (operator !== '=') {
      if (waits(right) || operator.length !== 2) throw new Error(`not supported: ${text(node)}`);
      return compound(node, left);
    }
    return `__o.set(${at(node)}, ${quoted(text(left))}, ${go(left.object)}, ${keyOf(left)}, ${go(right)})`;
  }

  const body = program.body.map((node) => go(node)).join('\n');
  const start = `const __w = globalThis.__watch('${name}'); const __o = __w.enter(); const __f = new Map();`;
  return `${start}\n${body}\n`;
}

const LOOPS = /^(While|DoWhile|For|ForOf|ForIn)Statement$/;

/**
 * For each decision, the places of the code that runs only when it goes the other way: `whenTrue` is skipped by a
 * condition that holds. `test` is the condition.
 */
export function skippedPlaces(source) {
  const program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  const found = {};
  const place = ({ start, end }) => `${start}:${end}`;
  const jumpOf = (node) => {
    const last = node?.type === 'BlockStatement' ? node.body.at(-1) : node;
    return /^(Break|Continue|Return|Throw)Statement$/.test(last?.type) ? last.type : null;
  };
  /** The statements that a jump at the end of an arm passes over. */
  const passed = (arm, parents) => {
    const jump = jumpOf(arm);
    if (!jump) return [];
    const skipped = [];
    const isEnd = (node) =>
      isFunction(node) ||
      (LOOPS.test(node.type) && /^(Break|Continue)/.test(jump)) ||
      (node.type === 'SwitchStatement' && jump === 'BreakStatement');
    for (let i = parents.length - 1; i > 0 && !isEnd(parents[i]); i--) {
      const parent = parents[i - 1];
      const list = parent.type === 'SwitchCase' ? parent.consequent : parent.body;
      if (Array.isArray(list)) skipped.push(...list.slice(list.indexOf(parents[i]) + 1));
      // The other rounds of a loop that a jump leaves.
      if (LOOPS.test(parent.type) && !isEnd(parent)) skipped.push(parent);
    }
    return skipped;
  };
  const visit = (node, parents) => {
    const path = [...parents, node];
    const add = (whenTrue, whenFalse, at = node) => {
      const places = (nodes) => nodes.filter(Boolean).map(({ start, end }) => [start, end]);
      const [test = null] = places([at.test ?? at.left]);
      found[place(at)] = { whenTrue: places(whenTrue), whenFalse: places(whenFalse), test };
    };
    const { consequent, alternate } = node;
    if (node.type === 'IfStatement')
      add([alternate, ...passed(consequent, path)], [consequent, ...passed(alternate, path)]);
    else if (node.type === 'ConditionalExpression') add([alternate], [consequent]);
    else if (node.type === 'LogicalExpression') add([], [node.right]);
    else if (/^(While|For)Statement$/.test(node.type)) add([], [node.body, node.update]);
    else if (node.type === 'SwitchStatement')
      node.cases.forEach((one, i) => {
        const last = node.cases.findIndex((other, k) => k >= i && jumpOf(other.consequent.at(-1)));
        const run = node.cases.slice(i, last < 0 ? undefined : last + 1).flatMap((other) => other.consequent);
        if (one.test) add([], run, one.test);
      });
    for (const child of childrenOf(node)) visit(child, path);
  };
  visit(program, []);
  return found;
}
