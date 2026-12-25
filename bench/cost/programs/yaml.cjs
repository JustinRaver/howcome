// A real library: js-yaml writes and reads a document with 3,000 entries.
const { join } = require('node:path');
const yaml = require(join(process.env.LIBRARIES, 'js-yaml'));

const entries = Array.from({ length: 3000 }, (_, i) => ({
  name: `service-${i}`,
  port: 3000 + i,
  tags: ['a', 'b', `t${i % 7}`],
  limits: { memory: `${i % 512}Mi`, cpu: (i % 10) / 10 },
}));
const text = yaml.dump({ entries });
const parsed = yaml.load(text);
console.log(text.length, parsed.entries.length, parsed.entries[2999].limits.memory);
