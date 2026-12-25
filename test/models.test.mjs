import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventKind } from '../dist/trace/kinds.js';
import { cases } from './helpers/flows.mjs';
import { investigate, temporaryFolder } from './helpers/record.mjs';

/**
 * Every case is a small program that ends with `probe(value)`. The value must depend on all lines that are marked
 * with `// yes`, and on none that are marked with `// no`.
 */
test('values keep their origins', async (t) => {
  const names = Object.keys(cases);
  const files = {
    'main.cjs': [
      'globalThis.probe = function probe(value) { return value; };',
      ...names.map((_, i) => `require('./case-${i}.cjs');`),
    ].join('\n'),
  };
  names.forEach((name, i) => (files[`case-${i}.cjs`] = cases[name].trim()));
  const folder = temporaryFolder(t, files);
  const { investigation, status, stderr } = investigate(folder, 'node', 'main.cjs');
  assert.equal(status, 0, stderr);
  const { trace, graph, explainer } = investigation;

  for (const [i, name] of names.entries()) {
    await t.test(name, () => {
      const file = trace.header.files.find((f) => f.path.endsWith(`/case-${i}.cjs`));
      const call = file.sites
        .flatMap((_, n) => graph.eventsAt(file.siteBase + n))
        .find((id) => trace.kind(id) === EventKind.Call && trace.extra(id).t === 'probe');
      assert.ok(call, 'the program reached probe()');
      const { events } = explainer.slice([call]);
      const lines = new Set();
      for (const id of events) {
        const place = explainer.place(id);
        if (place?.file === file) lines.add(place.line);
      }
      file.source.split('\n').forEach((text, n) => {
        if (text.endsWith('// yes')) assert.ok(lines.has(n + 1), `depends on: ${text}`);
        if (text.endsWith('// no')) assert.ok(!lines.has(n + 1), `does not depend on: ${text}`);
      });
    });
  }
});
