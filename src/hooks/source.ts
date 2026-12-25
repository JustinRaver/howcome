import { createRequire, stripTypeScriptTypes } from 'node:module';
import type { Mapping } from '../instrument/layout.js';

const { parse } = JSON;
const { defineProperty, getOwnPropertyDescriptor } = Object;

export interface JavaScript {
  code: string;
  /** Present when `code` is not the text of the file. Without an entry, positions are the same in both. */
  lines?: Mapping[];
}

const TYPESCRIPT = /\.[cm]?ts$/;
export const isTypeScript = (path: string): boolean => TYPESCRIPT.test(path);

interface TypeScriptApi {
  transpileModule?(
    source: string,
    options: { compilerOptions: Record<string, unknown>; fileName: string },
  ): { outputText: string; sourceMapText?: string };
}

/** JavaScript for a TypeScript file. Usually the types are only blanked out, so all positions stay the same. */
export function toJavaScript(source: string, path: string, isModule: boolean): JavaScript {
  try {
    const code = withoutTypes(source);
    return code === source ? { code } : { code, lines: [] };
  } catch (error) {
    const compiled = compileWithProject(source, path, isModule);
    if (!compiled) throw error;
    return compiled;
  }
}

/** Node warns that this function is experimental, but the program does not call it. */
function withoutTypes(source: string): string {
  const own = getOwnPropertyDescriptor(process, 'emitWarning');
  defineProperty(process, 'emitWarning', { value: () => {}, configurable: true, writable: true });
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' });
  } finally {
    if (own) defineProperty(process, 'emitWarning', own);
    else delete (process as Partial<NodeJS.Process>).emitWarning;
  }
}

/** For enums and other syntax that produces code: uses the compiler that the project itself has installed. */
function compileWithProject(source: string, path: string, isModule: boolean): JavaScript | null {
  let typescript: TypeScriptApi;
  try {
    typescript = createRequire(path)('typescript') as TypeScriptApi;
  } catch {
    return null;
  }
  if (typeof typescript.transpileModule !== 'function') return null;
  const { outputText, sourceMapText } = typescript.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      target: 'esnext',
      module: isModule ? 'esnext' : 'commonjs',
      sourceMap: true,
      verbatimModuleSyntax: isModule,
    },
  });
  const code = outputText.replace(/\/\/# sourceMappingURL=.*\s*$/, '');
  return sourceMapText ? { code, lines: decodeMappings(sourceMapText) } : { code };
}

const INLINE_MAP = /\n?\/\/# sourceMappingURL=data:application\/json[^,\n]*;base64,([\w+/=]+)\s*$/;

/** The output of a tool such as tsx or Babel. Its inline source map tells where the code comes from. */
export function fromTool(output: string): JavaScript {
  const map = INLINE_MAP.exec(output);
  if (!map) return { code: output };
  const lines = decodeMappings(Buffer.from(map[1]!, 'base64').toString());
  return { code: output.slice(0, map.index), lines };
}

const DIGITS = new Map(
  [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]),
);

/** The positions of a source map with a single source. */
export function decodeMappings(map: string): Mapping[] {
  const { mappings } = parse(map) as { mappings: string };
  const result: Mapping[] = [];
  let sourceLine = 0;
  let sourceColumn = 0;
  mappings.split(';').forEach((text, line) => {
    let column = 0;
    for (const segment of text ? text.split(',') : []) {
      const fields: number[] = [];
      let value = 0;
      let shift = 0;
      for (const character of segment) {
        const digit = DIGITS.get(character)!;
        value |= (digit & 31) << shift;
        shift += 5;
        if (digit & 32) continue;
        fields.push(value & 1 ? -(value >> 1) : value >> 1);
        value = shift = 0;
      }
      column += fields[0]!;
      if (fields.length < 4) continue;
      sourceLine += fields[2]!;
      sourceColumn += fields[3]!;
      result.push([line, column, sourceLine, sourceColumn]);
    }
  });
  return result;
}
