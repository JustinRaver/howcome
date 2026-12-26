import { arrowsOf, element, showSteps } from './answer.js';
import { createEditor, offsetOf } from './editor.js';

const OWN = 'own';
/** Typing pauses so long before the program runs, in milliseconds. */
const PAUSE = 250;
/** A program that is still running then is stopped, in milliseconds. */
const PATIENCE = 6000;
/** The same for an answer. */
const PATIENCE_FOR_ANSWER = 10_000;
/** Of a long output the page shows the beginning and the end. */
const FIRST_LINES = 10;
const LAST_LINES = 50;
/** Letters of a printed line in the question about it. */
const LONGEST_TITLE = 90;

/** There the field would open the keyboard and hide what the visitor wants to read. */
const HAS_FINGERS = matchMedia('(pointer: coarse)');
const IS_NARROW = matchMedia('(max-width: 960px)');

const $ = (selector) => document.querySelector(selector);
const select = $('#example');
const claim = $('#claim');
const share = $('#share');
const output = $('#output');
const answerBox = $('#answer');
const editor = createEditor($('.editor'), {
  onChange() {
    leaveExample();
    forget();
    runSoon();
  },
  onPoint: askAbout,
  onLine: askWhyNot,
});
const examples = await (await fetch('examples.json')).json();

// ---- a program and the worker that it runs in ----

/** The next worker loads while the visitor reads, so that a program starts at once. */
let spare = prepare();
let worker = null;
let timer;
const questions = new Map();
/** What the last run has left, or null while a program is running. */
let session = null;

function prepare() {
  const worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = () => (worker.isReady = true);
  return worker;
}

function runSoon() {
  clearTimeout(timer);
  timer = setTimeout(run, PAUSE);
}

/** The last run is about another text now. */
function forget() {
  worker?.terminate();
  worker = session = null;
  questions.clear();
}

function run() {
  clearTimeout(timer);
  forget();
  const own = (worker = spare);
  spare = prepare();
  $('.result').classList.add('busy');
  const patience = setTimeout(() => {
    if (own !== worker) return;
    own.terminate();
    if (!own.isReady) return showBug('It does not start in this browser.');
    showEnd('It was still running after 6 seconds, so the page has stopped it.', [
      'An endless loop? On the command line, Ctrl-C ends such a program, and ',
      element('code', {}, 'howcome why'),
      ' explains where it was.',
    ]);
  }, PATIENCE);
  own.onmessage = ({ data }) => {
    if (data.isReady) own.isReady = true;
    else if (own !== worker) return;
    else if ('id' in data) {
      questions.get(data.id)(data);
      questions.delete(data.id);
    } else {
      clearTimeout(patience);
      showRun(data);
    }
  };
  own.onerror = ({ message }) => {
    clearTimeout(patience);
    if (own === worker) showBug(message);
  };
  own.postMessage({ source: editor.text });
}

/** Resolves only while the program is the current one. */
let lastQuestion = 0;
function ask(question, ...args) {
  const id = ++lastQuestion;
  const own = worker;
  if (!own) return new Promise(() => {});
  own.postMessage({ id, ask: question, args });
  return new Promise((resolve) => {
    const patience = setTimeout(() => {
      if (own !== worker) return;
      own.terminate();
      worker = session = null;
      showEnd('The answer takes too long here.', ['Try it with fewer rounds.']);
    }, PATIENCE_FOR_ANSWER);
    questions.set(id, (data) => {
      clearTimeout(patience);
      resolve(data);
    });
  });
}

// ---- the output ----

const FAILURE = 'failure';
/** The number of the printed line that the answer is about, or FAILURE. It stays the same while somebody types. */
let subject = null;
let hadError = false;

function showRun({ bug, printed, error, syntaxErrorAt, places, skipped }) {
  if (bug) return showBug(bug);
  if (syntaxErrorAt) {
    showEnd('This is not a program yet.', [`${error} (line ${syntaxErrorAt.line})`]);
    return editor.tag('bad', [syntaxErrorAt.line]);
  }
  session = { places, skipped };
  if (printed.length === 0 && error === null)
    showEnd('It printed nothing.', ['Click a value in the code to see where it came from.']);
  else {
    showOutput(printed, error);
    const isNewError = error !== null && !hadError;
    const isThere = subject === FAILURE ? error !== null : subject < printed.length;
    if (subject === null || !isThere || isNewError) subject = error === null ? printed.length - 1 : FAILURE;
    askSubject();
  }
  hadError = error !== null;
  editor.tag('skipped', skipped);
}

function showOutput(printed, error) {
  const end = printed.length - LAST_LINES;
  const lines = printed.map(
    ({ text, method }, i) =>
      () =>
        outputLine(i, text, method),
  );
  const gap = () => element('li', { class: 'gap' }, `${(end - FIRST_LINES).toLocaleString('en')} more lines`);
  const shown = end > FIRST_LINES ? [...lines.slice(0, FIRST_LINES), gap, ...lines.slice(end)] : lines;
  if (error !== null) shown.push(() => outputLine(FAILURE, error, 'error'));
  output.replaceChildren(...shown.map((line) => line()));
}

function outputLine(about, text, method) {
  const quoted = text.length > LONGEST_TITLE ? `${text.slice(0, LONGEST_TITLE)}…` : text;
  const button = element(
    'button',
    {
      type: 'button',
      class: { error: 'bad', warn: 'warn' }[method] ?? '',
      onclick: async () => {
        subject = about;
        editor.select(null);
        await askSubject();
        comeIntoView();
      },
    },
    text || ' ',
  );
  button.about = about;
  button.question = `Why “${quoted}”?`;
  return element('li', {}, button);
}

function askSubject() {
  trail = [];
  if (subject === FAILURE) return follow('failure', []);
  const { question } = [...output.querySelectorAll('button')].find(({ about }) => about === subject) ?? {};
  return follow('why', [subject], { title: question });
}

// ---- the answers ----

/** The questions that led here, to go back. */
let trail = [];

async function follow(question, args, details = {}) {
  const { answer, none } = await ask(question, ...args);
  const empty = { summary: 'howcome has no answer to that.', steps: [], remarks: [none] };
  trail.push({ answer: answer ?? empty, ...details });
  showAnswer();
}

function showAnswer() {
  const { answer, event, title = answer.summary, values = [], count } = trail.at(-1);
  const isFirst = trail.length === 1;
  $('.result').classList.remove('busy');
  for (const button of output.querySelectorAll('button'))
    button.setAttribute('aria-pressed', isFirst && button.about === subject);
  answerBox.replaceChildren(
    element(
      'div',
      { class: 'question' },
      element('h2', {}, title),
      !isFirst && element('button', { type: 'button', class: 'back', onclick: goBack }, 'Back'),
    ),
    values.length > 1 ? showValues(values, count, event) : '',
    answer.steps.length > 0
      ? showSteps(answer, {
          asked: event ?? answer.steps[0].event,
          onAsk: async (next) => {
            editor.select(null);
            await follow('step', [next], { event: next });
            comeIntoView();
          },
          onLine: (line) => editor.show(line),
          onLight: light,
        })
      : '',
    ...answer.remarks.map((remark) => element('p', { class: 'remark' }, remark)),
  );
  editor.tag('bad', []);
  editor.tag(
    'part',
    answer.steps.map(({ line }) => line),
  );
  editor.tag(
    'asked',
    answer.steps.slice(0, 1).map(({ line }) => line),
  );
  connect(arrowsOf(answer));
  $('#status').textContent = `${title}: ${answer.steps.length} steps`;
}

/** The code ran several times. The visitor can choose which of its values to explain. */
function showValues(values, count, asked) {
  const before = count > values.length ? `the last ${values.length} are ` : '';
  return element(
    'p',
    { class: 'values' },
    `It had ${count.toLocaleString('en')} values here, ${before}in this order:`,
    ...values.map(({ event, value }) =>
      element(
        'button',
        {
          type: 'button',
          'aria-pressed': event === asked,
          onclick: () => {
            trail.pop();
            follow('step', [event], { event, values, count });
          },
        },
        value,
      ),
    ),
  );
}

function connect(arrows) {
  editor.connect(arrows);
  $('#hint').hidden = arrows.length === 0;
}

function light(step) {
  editor.light(step);
  const { steps } = trail.at(-1).answer;
  editor.tag('lit', step === null ? [] : [steps[step].line]);
}

function goBack() {
  trail.pop();
  editor.select(null);
  showAnswer();
  comeIntoView();
}

/** On a small screen the answer stands below the code, and may be out of sight. */
function comeIntoView() {
  const { top } = answerBox.getBoundingClientRect();
  const from = IS_NARROW.matches ? Math.max(0, $('.source').getBoundingClientRect().bottom) : 0;
  if (top < from || top > innerHeight - 150) scrollBy({ top: top - from - 16, behavior: 'smooth' });
}

/** Instead of an answer. */
function showEnd(title, text) {
  $('.result').classList.remove('busy');
  output.replaceChildren();
  connect([]);
  for (const name of ['part', 'asked', 'lit', 'skipped', 'bad']) editor.tag(name, []);
  answerBox.replaceChildren(
    element('div', { class: 'question' }, element('h2', {}, title)),
    element('p', { class: 'remark' }, ...text),
  );
  $('#status').textContent = title;
}

function showBug(text) {
  showEnd('howcome has failed here.', [text]);
}

// ---- questions about the code ----

/** The visitor has clicked into the code: the smallest expression around that place. */
async function askAbout(offset) {
  if (!session) return;
  const text = editor.text;
  const around = session.places
    .map((place) => ({
      ...place,
      start: offsetOf(text, place.line, place.column),
      end: offsetOf(text, place.endLine, place.endColumn),
    }))
    .filter(({ start, end }) => start <= offset && offset < end)
    .sort((a, b) => a.end - a.start - (b.end - b.start));
  const [place] = around;
  if (!place) return editor.select(null);
  editor.select(place.start, place.end);
  await follow('step', [place.event], place);
  comeIntoView();
}

async function askWhyNot(line) {
  if (!session?.skipped.includes(line)) return;
  editor.select(null);
  await follow('whyNot', [line]);
  comeIntoView();
}

// ---- examples and links ----

let isOwn = false;

function leaveExample() {
  if (isOwn) return;
  isOwn = true;
  select.value = OWN;
  claim.textContent = 'Why is it what it is?';
  $('.editor').classList.add('own');
  editor.field.readOnly = false;
  history.replaceState(null, '', location.pathname);
}

function choose(id) {
  const example = examples.find((one) => one.id === id);
  if (!example) {
    leaveExample();
    return run();
  }
  isOwn = false;
  select.value = id;
  claim.textContent = example.question;
  $('.editor').classList.remove('own');
  editor.field.readOnly = HAS_FINGERS.matches;
  history.replaceState(null, '', id === examples[0].id ? location.pathname : `#${id}`);
  editor.text = example.source;
  subject = null;
  run();
}

async function squeeze(data, Stream) {
  const stream = new Blob([data]).stream().pipeThrough(new Stream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function writeLink() {
  const bytes = await squeeze(editor.text, CompressionStream);
  const letters = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  return letters.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function readLink(letters) {
  const text = atob(letters.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = await squeeze(
    Uint8Array.from(text, (letter) => letter.charCodeAt(0)),
    DecompressionStream,
  );
  return new TextDecoder().decode(bytes);
}

$('#edit').addEventListener('click', () => {
  leaveExample();
  editor.field.focus();
});

share.addEventListener('click', async () => {
  if (isOwn) history.replaceState(null, '', `#s=${await writeLink()}`);
  const copied = navigator.clipboard.writeText(location.href).then(() => 'Copied');
  share.textContent = await copied.catch(() => 'See the address');
  setTimeout(() => (share.textContent = 'Copy link'), 1500);
});

select.replaceChildren(
  ...examples.map(({ id, name }) => element('option', { value: id }, `Example: ${name}`)),
  element('option', { value: OWN }, 'Your own program'),
);
select.addEventListener('change', () => choose(select.value));

async function start() {
  const link = location.hash.match(/^#s=(.+)/)?.[1];
  const shared = link && (await readLink(link).catch(() => null));
  if (shared === null || shared === undefined)
    return choose(examples.find(({ id }) => location.hash === `#${id}`)?.id ?? examples[0].id);
  const { hash } = location;
  leaveExample();
  history.replaceState(null, '', hash);
  editor.text = shared;
  // The program of somebody else does not run before the visitor has seen it.
  showEnd('This program comes from a link', [
    'Read it first. It runs in your browser when you press the button.',
  ]);
  answerBox.append(element('button', { type: 'button', class: 'primary', onclick: run }, 'Run it'));
}

addEventListener('hashchange', start);
await start();
