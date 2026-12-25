import * as acorn from 'acorn';
import { FunctionContext, Generator, MARK } from './context.js';
import { declareLocals, shadowDeclarations } from './functions.js';
import { LineIndex, layOut, type Mapping } from './layout.js';
import { analyze, hasUseStrict, type Node, patternNames } from './scope.js';
import { type Site, SiteTable } from './sites.js';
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
  mappings: Mapping[];
  links: ModuleLinks;
  /** Functions that run without being recorded. */
  leftAlone: { line: number; reason: string }[];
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
  const reason = analysis.leftAlone.get(program);
  if (reason) throw new NotRecordable(`the file contains ${reason}`);
  let prefix = '$h';
  while (source.includes(prefix)) prefix += '_';
  const table = new SiteTable(options.siteBase);
  const g = new Generator(source, analysis, table, options.moduleIndex, options.goal, prefix);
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
  const locals = [`${prefix}d0=0`, ...fn.names.slice(1), ...shadowDeclarations(g, scope)];
  let prologue = options.withoutHeader ? '' : `var ${prefix}=globalThis[Symbol.for("${RECORDER_KEY}")];`;
  prologue += declareLocals(locals);
  if (options.goal === 'commonjs') prologue += `${prefix}.commonjs(${options.moduleIndex},module,require);`;
  if (options.goal === 'module') prologue += moduleExports(g, program, options.moduleIndex);
  const lines = new LineIndex(source);
  const { code, mappings } = layOut(head + prologue + body, lines);
  const leftAlone = [...analysis.leftAlone].map(([node, why]) => ({
    line: lines.position(node.start).line + 1,
    reason: `the function contains ${why}`,
  }));
  return { code, sites: table.sites, mappings, links, leftAlone };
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
    const known = g.staticOrigin(binding);
    entries.push(`[${JSON.stringify(exported)}]:()=>${known || g.originOf(binding)}`);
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
