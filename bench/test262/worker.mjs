// Runs batches of test262 files, each in a new realm, first unchanged and then instrumented.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as module from 'node:module';
import * as util from 'node:util';
import vm from 'node:vm';
import { instrument, NotRecordable, RECORDER_NAME } from '../../dist/instrument/index.js';

const [suite, realmFolder] = process.argv.slice(2);
const TIMEOUT = 10_000;

const scripts = new Map();
const compile = (path, wrap) => {
  let script = scripts.get(path);
  if (!script) {
    const text = readFileSync(path, 'utf8');
    script = new vm.Script(wrap ? `(function(exports,require){${text}\n})` : text, { filename: path });
    scripts.set(path, script);
  }
  return script;
};

function recorderIn(context) {
  const loaded = new Map();
  const require = (from) => (name) => {
    if (name === 'node:util') return util;
    if (name === 'node:process') return process;
    if (name === 'node:module') return module;
    const path = join(from, name);
    if (!loaded.has(path)) {
      const exports = {};
      loaded.set(path, exports);
      compile(path, true).runInContext(context)(exports, require(dirname(path)));
    }
    return loaded.get(path);
  };
  const load = require(realmFolder);
  const { Recorder } = load('./runtime/recorder.js');
  const recorder = new Recorder(4);
  const texts = [];
  recorder.codeAt = (site) => {
    const { source, base, sites } = texts.findLast((t) => t.base <= site);
    return source.slice(sites[site - base][1], sites[site - base][2]);
  };
  load('./runtime/function-text.js').restoreFunctionText(recorder);
  return { recorder, texts };
}

function newRealm() {
  const context = vm.createContext({}, { microtaskMode: undefined });
  const output = [];
  context.print = (text) => output.push(String(text));
  context.$262 = {
    global: vm.runInContext('globalThis', context),
    gc: globalThis.gc,
    evalScript: (code) => vm.runInContext(code, context),
    createRealm: () => newRealm().context.$262,
    detachArrayBuffer: (buffer) => structuredClone(buffer, { transfer: [buffer] }),
    IsHTMLDDA: undefined,
    agent: {},
  };
  return { context, output };
}

const describe = (error) => {
  try {
    if (typeof error === 'object' && error !== null)
      return `${error.constructor?.name ?? error.name}: ${String(error.message).slice(0, 300)}`;
    return `threw ${String(error)}`;
  } catch {
    return 'threw something that cannot be printed';
  }
};

function frontMatter(source) {
  const yaml = /\/\*---([\s\S]*?)---\*\//.exec(source)?.[1] ?? '';
  const list = (name) => {
    const inline = new RegExp(`^${name}:\\s*\\[([^\\]]*)\\]`, 'm').exec(yaml);
    if (inline)
      return inline[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const block = new RegExp(`^${name}:\\s*\\n((?:\\s+-\\s.*\\n?)+)`, 'm').exec(yaml);
    return block
      ? block[1]
          .split('\n')
          .map((s) => s.replace(/^\s+-\s*/, '').trim())
          .filter(Boolean)
      : [];
  };
  const negative = /^negative:\s*\n((?:\s+.*\n?)+)/m.exec(yaml)?.[1];
  return {
    flags: list('flags'),
    includes: list('includes'),
    negative: negative && {
      phase: /phase:\s*(\w+)/.exec(negative)?.[1],
      type: /type:\s*(\w+)/.exec(negative)?.[1],
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

function rewrite(realm, path, source, goal) {
  const { recorder, texts } = (realm.howcome ??= recorderIn(realm.context));
  const base = recorder.sites.length;
  const result = instrument(source, {
    goal,
    moduleIndex: recorder.modules.length,
    siteBase: base,
  });
  if (result.leftAlone.length) realm.leftAlone = true;
  for (const site of result.sites) recorder.sites.push(site);
  recorder.addModule(path, result.links);
  recorder.resolve = (specifier, parent) => join(dirname(parent), specifier);
  texts.push({ source, base, sites: result.sites });
  Object.defineProperty(realm.context, RECORDER_NAME, {
    value: recorder,
    enumerable: false,
    configurable: true,
  });
  return result.code;
}

async function execute(path, source, meta, strict, instrumented) {
  const realm = newRealm();
  const { context, output } = realm;
  const isModule = meta.flags.includes('module');
  const isAsync = meta.flags.includes('async');
  const transform = (file, text, goal) => {
    if (!instrumented) return text;
    try {
      return rewrite(realm, file, text, goal);
    } catch (error) {
      if (error instanceof NotRecordable) {
        realm.leftAlone = true;
        return text;
      }
      if (error instanceof SyntaxError) return text;
      throw error;
    }
  };
  if (!meta.flags.includes('raw')) {
    for (const name of [
      'sta.js',
      'assert.js',
      ...(isAsync ? ['doneprintHandle.js'] : []),
      ...meta.includes,
    ]) {
      compile(join(suite, 'harness', name)).runInContext(context);
    }
  }
  let outcome = 'pass';
  let phase = 'parse';
  try {
    const modules = new Map();
    const load = (file) => {
      let module = modules.get(file);
      if (!module) {
        module = new vm.SourceTextModule(transform(file, readFileSync(file, 'utf8'), 'module'), {
          context,
          identifier: file,
          importModuleDynamically: dynamic(file),
        });
        modules.set(file, module);
      }
      return module;
    };
    const dynamic = (from) => async (specifier) => {
      const module = load(join(dirname(from), specifier));
      if (module.status === 'evaluating' || module.status === 'evaluated') return module;
      module.ready ??= (async () => {
        await module.link((s, parent) => load(join(dirname(parent.identifier), s)));
        await module.evaluate();
      })();
      await module.ready;
      return module;
    };
    if (isModule) {
      const module = load(path);
      await module.link((s, parent) => load(join(dirname(parent.identifier), s)));
      phase = 'runtime';
      const evaluation = module.evaluate();
      await Promise.race([evaluation, settle()]);
    } else {
      const text = strict ? `"use strict";\n${source}` : source;
      const script = new vm.Script(transform(path, text, 'script'), {
        filename: path,
        importModuleDynamically: dynamic(path),
      });
      phase = 'runtime';
      script.runInContext(context, { timeout: TIMEOUT });
    }
    if (isAsync) {
      await settle();
      const done = output.find((line) => line.startsWith('Test262:Async'));
      if (done !== 'Test262:AsyncTestComplete') outcome = done ?? 'the asynchronous test did not finish';
    }
    if (meta.negative) outcome = `expected ${meta.negative.type}`;
  } catch (error) {
    const matches = meta.negative && (error?.constructor?.name ?? error?.name) === meta.negative.type;
    outcome = matches ? 'pass' : `${phase}: ${describe(error)}`;
  }
  return { outcome, leftAlone: !!realm.leftAlone };
}

// Many tests leave rejected promises behind on purpose.
process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});
process.on('disconnect', () => process.exit(0));
process.on('message', async (batch) => {
  for (const test of batch) {
    const result = { test, runs: 0, passBefore: 0, notRecorded: 0, changed: [] };
    const path = join(suite, test);
    const source = readFileSync(path, 'utf8');
    const meta = frontMatter(source);
    const { flags } = meta;
    const both = !flags.some((f) => ['onlyStrict', 'noStrict', 'module', 'raw'].includes(f));
    const modes = both ? [false, true] : [flags.includes('onlyStrict')];
    for (const strict of modes) {
      const before = await execute(path, source, meta, strict, false);
      const after = await execute(path, source, meta, strict, true);
      result.runs++;
      if (before.outcome === 'pass') result.passBefore++;
      if (after.leftAlone) result.notRecorded++;
      if ((before.outcome === 'pass') !== (after.outcome === 'pass')) {
        result.changed.push({
          test,
          mode: strict ? 'strict' : 'default',
          before: before.outcome,
          after: after.outcome,
        });
      }
    }
    process.send(result);
  }
});
