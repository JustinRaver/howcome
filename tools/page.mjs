/** Puts the live page together: node tools/page.mjs [FOLDER]. Needs dist/howcome-web.mjs, see tools/web.mjs. */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const site = process.argv[2] ?? 'build/site';
const EXAMPLES = {
  'lost-update': 'a total that is too small',
  'last-index': 'a count that is too small',
  'shared-settings': 'rights for everybody',
  'unknown-item': 'an item that is there',
  'not-a-number': 'NaN',
  'old-results': 'old search results',
  'one-board': 'three equal rows',
  median: 'a wrong median',
  constructor: 'a word that is a function',
};

/** The first line of an example is a comment with the question. */
function readExample([id, name]) {
  const [first, ...rest] = readFileSync(join('examples', `${id}.js`), 'utf8').split('\n');
  return { id, name, question: first.replace(/^\/\/ /, ''), source: rest.join('\n').trimEnd() };
}

mkdirSync(site, { recursive: true });
cpSync('web', site, { recursive: true });
cpSync('dist/howcome-web.mjs', join(site, 'howcome.js'));
writeFileSync(join(site, 'examples.json'), JSON.stringify(Object.entries(EXAMPLES).map(readExample)));
console.log(`${site}: ${Object.keys(EXAMPLES).length} examples`);
