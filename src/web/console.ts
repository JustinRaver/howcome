import { eachEntry, isArray } from '../runtime/safe.js';
import { format, inspect, type InspectOptions, widthOf } from './inspect.js';
import { stackOf } from './stack.js';
import { types } from './types.js';

const { ceil } = Math;
const { hasOwn, keys: keysOf } = Object;
const { now } = performance;

/** Gets every text that the program prints, and the method that it called. */
export type Print = (method: string, text: string) => void;
export type Console = Record<string, (...args: never[]) => void>;

export const RECORDED_METHODS = ['log', 'info', 'debug', 'warn', 'error'] as const;

/** The methods of `console` with the texts of Node. */
export function makeConsole(print: Print): Console {
  let indentation = '';
  const counts: Record<string, number> = { __proto__: null } as never;
  const starts: Record<string, number> = { __proto__: null } as never;
  const write = (method: string, text: string): void => {
    let shown = indentation;
    for (let i = 0; i < text.length; i++) shown += text[i] === '\n' ? `\n${indentation}` : text[i]!;
    print(method, indentation ? shown : text);
  };
  const own = {
    dir(value: unknown, options?: InspectOptions): void {
      write('dir', inspect(value, { customInspect: false, ...options }));
    },
    assert(condition?: unknown, ...args: unknown[]): void {
      if (condition) return;
      const [first, ...rest] = args;
      const isText = typeof first === 'string';
      const all = isText ? [`Assertion failed: ${first}`, ...rest] : ['Assertion failed', ...args];
      write('assert', format(all));
    },
    trace(...args: unknown[]): void {
      const error = new Error(format(args));
      error.name = 'Trace';
      write('trace', String(stackOf(error)));
    },
    count(label: unknown = 'default'): void {
      const name = `${label as string}`;
      counts[name] = (counts[name] ?? 0) + 1;
      write('count', `${name}: ${counts[name]}`);
    },
    countReset(label: unknown = 'default'): void {
      counts[`${label as string}`] = 0;
    },
    group(...args: unknown[]): void {
      if (args.length > 0) write('group', format(args));
      indentation += '  ';
    },
    groupEnd(): void {
      indentation = indentation.slice(2);
    },
    table(data: unknown, columns?: string[]): void {
      const isObject = typeof data === 'object' && data !== null;
      write('table', isObject ? table(data, columns) : format([data]));
    },
    time(label: unknown = 'default'): void {
      starts[`${label as string}`] ??= now.call(performance);
    },
    timeLog(label: unknown = 'default', ...args: unknown[]): void {
      const start = starts[`${label as string}`];
      if (start === undefined) return;
      write('timeLog', format([`${label as string}: ${duration(now.call(performance) - start)}`, ...args]));
    },
    timeEnd(label: unknown = 'default'): void {
      own.timeLog(label);
      delete starts[`${label as string}`];
    },
    clear(): void {},
  };
  const all: Console = { ...own, groupCollapsed: own.group, dirxml: named('dirxml') };
  for (const method of RECORDED_METHODS) all[method] = named(method);
  return all;

  /** The name of a function appears in stack traces and when it is printed. */
  function named(method: string): (...args: unknown[]) => void {
    return { [method]: (...args: unknown[]): void => write(method, format(args)) }[method]!;
  }
}

const duration = (time: number): string =>
  time >= 1000 ? `${(time / 1000).toFixed(3)}s` : `${Number(time.toFixed(3))}ms`;

function table(data: object, columns?: string[]): string {
  const cell = (value: unknown): string => {
    const isLarge =
      typeof value === 'object' && value !== null && !isArray(value) && keysOf(value).length > 2;
    return inspect(value, { depth: isLarge ? -1 : 0, maxArrayLength: 3, breakLength: Infinity });
  };
  const isMap = types.isMap(data);
  if (isMap || types.isSet(data)) {
    const heads = isMap ? ['(iteration index)', 'Key', 'Values'] : ['(iteration index)', 'Values'];
    const rows: string[][] = [];
    eachEntry(data, isMap, Infinity, (key, value) =>
      rows.push([String(rows.length), cell(key), ...(isMap ? [cell(value)] : [])]),
    );
    return drawn(heads, rows);
  }
  const heads: string[] = [];
  const rows = keysOf(data).map((key) => {
    const item = (data as Record<string, unknown>)[key];
    const isSimple = item === null || (typeof item !== 'object' && typeof item !== 'function');
    const cells: Record<string, string> = { __proto__: null } as never;
    if (!isSimple || columns)
      for (const name of columns ?? keysOf(item as object)) {
        if (!heads.includes(name)) heads.push(name);
        cells[name] = !isSimple && hasOwn(item, name) ? cell((item as Record<string, unknown>)[name]) : '';
      }
    return { key, cells, value: isSimple && !columns ? cell(item) : null };
  });
  const hasValues = rows.some(({ value }) => value !== null);
  return drawn(
    ['(index)', ...heads, ...(hasValues ? ['Values'] : [])],
    rows.map(({ key, cells, value }) => [
      key,
      ...heads.map((name) => cells[name] ?? ''),
      ...(hasValues ? [value ?? ''] : []),
    ]),
  );
}

function drawn(heads: string[], rows: string[][]): string {
  // A table can have more rows than a call can have arguments.
  const widths = heads.map((head, i) =>
    rows.reduce((most, row) => Math.max(most, widthOf(row[i]!)), widthOf(head)),
  );
  const line = (cells: string[]): string =>
    `│ ${cells.map((cell, i) => cell + ' '.repeat(ceil(widths[i]! - widthOf(cell)))).join(' │ ')} │`;
  const rule = (left: string, middle: string, right: string): string =>
    left + widths.map((width) => '─'.repeat(width + 2)).join(middle) + right;
  return [rule('┌', '┬', '┐'), line(heads), rule('├', '┼', '┤'), ...rows.map(line), rule('└', '┴', '┘')].join(
    '\n',
  );
}
