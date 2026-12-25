import * as acorn from 'acorn';
import { FunctionContext, Generator, MARK } from './context.js';
import { declareLocals, shadowDeclarations } from './functions.js';
import { LineIndex, layOut, type Mapping } from './layout.js';
import { analyze, hasUseStrict, type Node, patternNames } from './scope.js';
import { type Mark, type Site, SiteTable } from './sites.js';
import { statements } from './statements.js';

export type Goal = 'module' | 'commonjs' | 'script';

export interface InstrumentOptions {
  goal: Goal;
  /** Number of the file in the recorder; the generated code passes it on. */
  moduleIndex: number;
  /** First site id for this file. */
  siteBase: number;
  /** Leaves out the line that fetches the recorder, for hosts that provide the variable themselves. */
  withoutHeader?: boolean;
  /** Line that the programmer sees for an offset, when a tool has made `source` from another text. */
  lineOf?: (offset: number) => number;
}

export interface ImportRecord {
  source: string;
  /** Exported name, or `*` for the whole namespace. */
  name: string;
}

export interface ModuleLinks {
  /** Local name → what it was imported from. */
  imports: Record<string, ImportRecord>;
  /** Exported name → what it is passed on from. */
  reexports: Record<string, ImportRecord>;
  /** Modules of `export * from`. */
  stars: string[];
}

export interface Instrumented {
  code: string;
  sites: Site[];
  marks: Mark[];
  mappings: Mapping[];
  links: ModuleLinks;
  /** Functions that run without being recorded. */
  leftAlone: LeftAlone[];
}

/** A part of a file that runs without being recorded. */
export interface LeftAlone {
  start: number;
  end: number;
  reason: string;
}

/** Why a file runs without being recorded. */
export class NotRecordable extends Error {}

export const RECORDER_KEY = 'howcome.recorder';

export function parse(source: string, goal: Goal): acorn.Program {
  return acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: goal,
    allowHashBang: true,
    allowReturnOutsideFunction: goal === 'commonjs',
  });
}

/** Rewrites a program so that it does the same as before and also records where every value comes from. */
export function instrument(source: string, options: InstrumentOptions): Instrumented {
  if (source.includes(MARK))
    throw new NotRecordable('the file contains a character that howcome uses itself');
  const program = parse(source, options.goal);
  const analysis = analyze(program);
  let prefix = '$h';
  while (source.includes(prefix)) prefix += '_';
  const table = new SiteTable(options.siteBase);
  const lines = new LineIndex(source);
  const lineOf = options.lineOf ?? ((offset: number) => lines.position(offset).line);
  const hoisted = new Set(options.goal === 'module' ? program.body.map(declaredFunction) : []);
  const g = new Generator(
    source,
    analysis,
    table,
    options.moduleIndex,
    options.goal,
    prefix,
    lineOf,
    hoisted,
  );
  if (hasUseStrict(program.body)) g.strict = true;
  const fn = new FunctionContext('program', prefix);
  const scope = analysis.scopes.get(program)!;
  const directives = program.body.filter(
    (n) => n.type === 'ExpressionStatement' && n.directive !== undefined,
  );
  const { head, links, body } = g.inFunction(fn, fn.decision(), () => {
    const start = statements(g, directives);
    const main = statements(g, (program.body as Node[]).slice(directives.length), scope);
    return { head: start, body: main, links: moduleLinks(program) };
  });
  const prologue = setUp(g, program, options, [
    `${prefix}d0=0`,
    ...fn.names.slice(1),
    ...shadowDeclarations(g, scope),
  ]);
  const { code, mappings } = layOut(head + prologue + body, lines);
  const leftAlone = [...analysis.leftAlone].map(([node, why]) => ({
    start: node.start,
    end: node.end,
    reason: `the ${/Function/.test(node.type) ? 'function' : 'statement'} contains ${why}`,
  }));
  return { code, sites: table.sites, marks: g.marks, mappings, links, leftAlone };
}

const declaredFunction = (node: Node): Node =>
  (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') && node.declaration
    ? node.declaration
    : node;

/** Code that connects a file with the recorder before anything in it runs. */
function setUp(g: Generator, program: acorn.Program, options: InstrumentOptions, locals: string[]): string {
  const { h, counts } = g;
  const { goal, moduleIndex } = options;
  const recorder = options.withoutHeader ? [] : [`${h}=globalThis[Symbol.for("${RECORDER_KEY}")]`];
  const variables = [...recorder, `${counts}=${h}.counts(${moduleIndex},${g.marks.length})`, ...locals];
  if (goal !== 'module') {
    const own = goal === 'commonjs' ? `${h}.commonjs(${moduleIndex},module,require);` : '';
    return declareLocals(variables) + own;
  }
  // When modules import each other, a function of this one can be called before the module itself has started.
  const names = variables.map((variable) => variable.replace(/=[^]*/, ''));
  const values = variables.filter((variable) => variable.includes('='));
  const setup = `${values.join()};${moduleExports(g, program, moduleIndex)}`;
  return `${declareLocals(names)}function ${h}init(){${setup}}${h}||${h}init();`;
}

const exportedName = (node: acorn.Identifier | acorn.Literal): string =>
  node.type === 'Identifier' ? node.name : String(node.value);

/** Code that tells the recorder how to look up the origins of the exported variables. */
function moduleExports(g: Generator, program: acorn.Program, moduleIndex: number): string {
  const scope = g.analysis.scopes.get(program)!;
  const entries: string[] = [];
  const add = (exported: string, local: string): void => {
    const binding = scope.names.get(local);
    if (!binding || binding.kind === 'import') return;
    entries.push(`[${JSON.stringify(exported)}]:()=>${g.originOf(binding)}`);
  };
  for (const node of program.body) {
    if (node.type === 'ExportDefaultDeclaration') {
      const { declaration } = node;
      const isNamed = declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration';
      if (isNamed && declaration.id) add('default', declaration.id.name);
      else if (g.defaultOrigin !== '0') entries.push(`default:()=>${g.defaultOrigin}`);
    }
    if (node.type !== 'ExportNamedDeclaration' || node.source) continue;
    const { declaration } = node;
    if (declaration?.type === 'VariableDeclaration') {
      for (const { id } of declaration.declarations) for (const { name } of patternNames(id)) add(name, name);
    } else if (declaration?.id) add(declaration.id.name, declaration.id.name);
    for (const { local, exported } of node.specifiers) add(exportedName(exported), exportedName(local));
  }
  return `${g.h}.module(${moduleIndex},{${entries.join()}});`;
}

function moduleLinks(program: acorn.Program): ModuleLinks {
  const links: ModuleLinks = { imports: {}, reexports: {}, stars: [] };
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        const name =
          specifier.type === 'ImportSpecifier'
            ? exportedName(specifier.imported)
            : specifier.type === 'ImportDefaultSpecifier'
              ? 'default'
              : '*';
        links.imports[specifier.local.name] = { source: String(node.source.value), name };
      }
    } else if (node.type === 'ExportNamedDeclaration' && node.source) {
      for (const { local, exported } of node.specifiers) {
        links.reexports[exportedName(exported)] = {
          source: String(node.source.value),
          name: exportedName(local),
        };
      }
    } else if (node.type === 'ExportAllDeclaration') {
      const source = String(node.source.value);
      if (node.exported) links.reexports[exportedName(node.exported)] = { source, name: '*' };
      else links.stars.push(source);
    }
  }
  for (const node of program.body) {
    if (node.type !== 'ExportNamedDeclaration' || node.source) continue;
    for (const { local, exported } of node.specifiers) {
      const imported = links.imports[exportedName(local)];
      if (imported) links.reexports[exportedName(exported)] = imported;
    }
  }
  return links;
}
