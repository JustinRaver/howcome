// Asks howcome about the last recorded run and checks whether the faulty line is in the answer.
// usage: node judge.mjs <folder of the traces> <file> <line,line…>   prints JSON
import { realpathSync } from 'node:fs';
import { byFailure, failuresOf, Investigation, loadTraces } from '../../dist/answer/questions.js';
import { SiteKind } from '../../dist/instrument/sites.js';

const [traces, faultyFile, faultyLines] = process.argv.slice(2);
const file = realpathSync(faultyFile);
const lines = new Set(faultyLines.split(',').map(Number));
const isFaulty = (place) => !!place && place.file.path === file && lines.has(place.line);

const result = { failure: false, known: false, full: false, short: false, rows: 0, executed: 0, slice: 0 };
const investigations = byFailure(loadTraces(traces)).map((trace) => new Investigation(trace));
const [first] = failuresOf(investigations, true);
if (first) {
  const { investigation, failure } = first;
  const { trace } = investigation;
  result.failure = true;
  result.message = failure.message.slice(0, 200);
  const { graph, explainer } = investigation;
  const executed = new Set();
  const seen = new Set();
  for (let id = trace.first; id < trace.end; id++) {
    const siteId = trace.siteId(id);
    if (seen.has(siteId)) continue;
    seen.add(siteId);
    const place = explainer.place(id);
    if (place) executed.add(`${place.file.path}:${place.line}`);
    if (isFaulty(place)) result.ran = true;
  }
  result.executed = executed.size;
  result.dropped = trace.first > 1;
  if (failure.event !== 0 && trace.has(failure.event)) judge();

  function judge() {
    result.known = true;
    const start = process.cpuUsage();
    const answer = investigation.failure(failure);
    result.rows = answer.steps.length;
    // How many lines an answer would need to show the faulty one.
    const lineKeys = explainer.importantLines(explainer.explain([failure.event], 200), Infinity);
    const position = lineKeys.findIndex((key) => [...lines].some((line) => key === `${file}:${line}`));
    if (position >= 0) result.rank = position + 1;
    result.short = answer.steps.some(
      (s) => investigation.findFile(s.file)?.path === file && lines.has(s.line),
    );
    const { events, complete } = explainer.slice([failure.event]);
    result.complete = complete;
    const places = new Set();
    for (const id of events) {
      if (id < 0 && graph.trace.siteKind(id) === SiteKind.Module) continue;
      const place = explainer.place(id);
      if (!place) continue;
      places.add(`${place.file.path}:${place.line}`);
      if (isFaulty(place)) result.full = true;
    }
    result.slice = places.size;
    const used = process.cpuUsage(start);
    result.seconds = (used.user + used.system) / 1e6;
  }
}
process.stdout.write(JSON.stringify(result));
