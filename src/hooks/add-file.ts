import { type Goal, instrument, type InstrumentOptions } from '../instrument/index.js';
import type { Mapping } from '../instrument/layout.js';
import type { Recorder } from '../runtime/recorder.js';
import type { TraceFile } from '../trace/format.js';

export interface Added {
  file: TraceFile;
  /** What runs instead of the source. */
  code: string;
  mappings: Mapping[];
}

/** Rewrites a file of the program and makes it known to the recorder. */
export function addFile(
  recorder: Recorder,
  url: string,
  { path, source, original }: Pick<TraceFile, 'path' | 'source' | 'original'>,
  goal: Exclude<Goal, 'script'>,
  lineOf?: InstrumentOptions['lineOf'],
): Added {
  const siteBase = recorder.sites.length;
  const { code, mappings, sites, marks, links, leftAlone } = instrument(source, {
    goal,
    moduleIndex: recorder.modules.length,
    siteBase,
    ...(lineOf ? { lineOf } : {}),
  });
  for (const site of sites) recorder.sites.push(site);
  recorder.addModule(url, links);
  if (leftAlone.length) recorder.heap.isMistrusted = true;
  const file: TraceFile = {
    path,
    source,
    siteBase,
    sites,
    marks,
    counts: [],
    leftAlone,
    goal,
    ...(original ? { original } : {}),
  };
  return { file, code, mappings };
}

/** What the programmer wrote at a site. */
export function codeAt(file: TraceFile, site: number): string {
  const [, start, end] = file.sites[site - file.siteBase]!;
  return file.source.slice(start, end);
}
