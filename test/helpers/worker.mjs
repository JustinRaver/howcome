// Runs programs with dist/howcome-web.mjs where only the globals of a browser worker exist, and prints all answers.
// usage: node --experimental-vm-modules worker.mjs <file with programs>   [{ "name": "a.js", "source": "…" }, …]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const bundle = fileURLToPath(new URL('../../dist/howcome-web.mjs', import.meta.url));
const code = readFileSync(bundle, 'utf8');
const programs = JSON.parse(readFileSync(process.argv[2], 'utf8'));

let reject = () => {};
process.on('unhandledRejection', (reason) => reject(reason));

/** The globals of a module worker that the language itself does not have. */
function makeWorker() {
  const files = new Map();
  const listeners = { unhandledrejection: [], error: [] };
  const context = vm.createContext({
    setTimeout: (...args) => numbered(setTimeout(...args)),
    setInterval: (...args) => numbered(setInterval(...args)),
    clearTimeout: (id) => clearTimeout(timers.get(id)),
    clearInterval: (id) => clearInterval(timers.get(id)),
    queueMicrotask,
    structuredClone,
    performance,
    TextEncoder,
    TextDecoder,
    addEventListener: (type, listener) => listeners[type].push(listener),
    Blob: class Blob {
      constructor(parts) {
        this.text = parts.join('');
      }
    },
    URL: class extends URL {
      static createObjectURL(blob) {
        const url = `blob:test/${files.size}`;
        files.set(url, blob.text);
        return url;
      }
      static revokeObjectURL() {}
    },
  });
  vm.runInContext('globalThis.self = globalThis', context);
  context.onunhandledrejection = null;
  // The one of Node belongs to its inspector.
  delete context.console;
  reject = (reason) => {
    for (const listener of listeners.unhandledrejection) listener({ reason, preventDefault() {} });
  };
  const load = async (text, identifier) => {
    const module = new vm.SourceTextModule(text, {
      context,
      identifier,
      importModuleDynamically: (url) => load(files.get(url), url),
    });
    await module.link((name) => {
      throw new Error(`The bundle imports ${name}`);
    });
    await module.evaluate();
    return module;
  };
  return { context, load };
}

/** Browsers give numbers for timers. These can be told from the numbers of the programs. */
const timers = new Map();
function numbered(timer) {
  const id = Number(`777777${timers.size}`);
  timers.set(id, timer);
  return id;
}

const attempt = (ask) => {
  try {
    return ask();
  } catch (error) {
    if (typeof error.message !== 'string' || error.name === 'TypeError') throw error;
    return { none: error.message };
  }
};

const results = [];
for (const { name, source } of programs) {
  const { load } = makeWorker();
  const { run, text } = (await load(code, 'howcome-web.mjs')).namespace;
  const live = [];
  const session = await run(source, { name, onPrint: (printed) => live.push(printed) });
  // Node may still have to report other rejected promises of this program, which belong to its own worker.
  await new Promise(setImmediate);
  const lines = source.split('\n').map((_, i) => i + 1);
  results.push({
    name,
    live,
    printed: session.printed,
    error: session.error,
    syntaxErrorAt: session.syntaxErrorAt,
    failure: session.failure,
    text: session.failure && text(session.failure),
    why: session.printed.map(({ event }, i) => event > 0 && attempt(() => session.why(i))),
    step: session.printed.map(({ event }) => event > 0 && attempt(() => session.step(event))),
    whyNot: lines.map((line) => attempt(() => session.whyNot(line))),
    at: lines.map((line) => attempt(() => session.at(line, null, null))),
    places: session.places().map((place) => ({ ...place, step: attempt(() => session.step(place.event)) })),
    skipped: session.skipped(),
    values: lines.map((line) => attempt(() => session.values(line, null))),
  });
}
process.stdout.write(JSON.stringify(results));
