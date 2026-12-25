// Single faults of the kinds that programmers make, chosen from the syntax tree of a file.
import { parse } from 'acorn';

const OPERATORS = {
  ...{ '===': '!==', '!==': '===', '==': '!=', '!=': '==' },
  ...{ '<': '<=', '<=': '<', '>': '>=', '>=': '>', '+': '-', '-': '+', '*': '/', '/': '*', '%': '*' },
  ...{ '&&': '||', '||': '&&', '??': '&&', '&': '|', '|': '&', '<<': '>>', '>>': '<<' },
  ...{ '+=': '-=', '-=': '+=', '*=': '/=', '/=': '*=', '++': '--', '--': '++' },
};
const CONDITIONS = new Set(['IfStatement', 'WhileStatement', 'ConditionalExpression']);

/** All faults of a file as `{ kind, start, end, text, at }`; `at` is the position that counts as the faulty one. */
export function faultsOf(source) {
  const program = parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'commonjs',
    allowHashBang: true,
  });
  const text = (node) => source.slice(node.start, node.end);
  const faults = [];
  const names = [];
  const nodes = [];
  const add = (kind, node, replacement, at = node.start) =>
    faults.push({ kind, start: node.start, end: node.end, text: replacement, at });

  const visit = (node, parent) => {
    nodes.push([node, parent]);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type') continue;
      for (const child of Array.isArray(value) ? value : [value]) if (child?.type) visit(child, node);
    }
  };
  visit(program, null);
  for (const [node] of nodes) {
    if (node.type === 'MemberExpression' && !node.computed) names.push(node.property.name);
  }

  for (const [node, parent] of nodes) {
    if (node.operator in OPERATORS && node.right) {
      // The operator stands between the operands, possibly with comments around it.
      const start = node.left.end + source.slice(node.left.end, node.right.start).indexOf(node.operator);
      const mixes = node.operator === '&&' && /\?\?/.test(text(node));
      if (!mixes) {
        add('operator', { start, end: start + node.operator.length }, OPERATORS[node.operator]);
      }
    }
    if (node.type === 'UpdateExpression') {
      const start = node.prefix ? node.start : node.end - 2;
      add('operator', { start, end: start + 2 }, OPERATORS[node.operator]);
    }
    if (node.type === 'Literal' && node.directive === undefined && parent.type !== 'ExpressionStatement') {
      const isKey = parent.type === 'Property' && parent.key === node;
      const isRequire = parent.type === 'CallExpression' && parent.callee.name === 'require';
      if (typeof node.value === 'number') add('constant', node, String(node.value + 1));
      else if (typeof node.value === 'boolean') add('constant', node, String(!node.value));
      else if (typeof node.value === 'string' && !isKey && !isRequire) {
        add('constant', node, JSON.stringify(`${node.value}x`));
      }
    }
    if (CONDITIONS.has(node.type)) add('condition', node.test, `!(${text(node.test)})`);
    if (node.type === 'MemberExpression' && !node.computed && names.length > 1) {
      const other =
        names[(names.indexOf(node.property.name) + 1 + (node.start % (names.length - 1))) % names.length];
      if (other !== node.property.name) add('property name', node.property, other);
    }
    if (
      node.type === 'ExpressionStatement' &&
      !node.directive &&
      /Block|Program|SwitchCase/.test(parent.type)
    ) {
      add('dropped statement', node, ';');
    }
    if (node.type === 'CallExpression' && node.arguments.length > 1) {
      const [a, b] = node.arguments;
      if (text(a) !== text(b) && a.type !== 'SpreadElement' && b.type !== 'SpreadElement') {
        const span = { start: a.start, end: b.end };
        add('swapped arguments', span, text(b) + source.slice(a.end, b.start) + text(a), node.start);
      }
    }
  }
  return faults;
}

/** Small deterministic generator of random numbers (mulberry32). */
export function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
