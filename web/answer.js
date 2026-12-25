// Shows an answer of howcome: the causes, each with its line, what happened there, and a way to ask further.
export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'class') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (value === true) node.setAttribute(name, '');
    else if (value !== false && value != null) node.setAttribute(name, value);
  }
  node.append(...children.flat(2).filter((child) => child != null && child !== false));
  return node;
}

/** These say that a line ran, all others that a value came from there. */
const DECISIONS = new Set(['decision', 'omission']);

/** The arrows of an answer: from the line of each cause to the line of the step that led to it. */
export function arrowsOf({ steps }) {
  return steps
    .map(({ line, from, relation }, step) => ({
      from: line,
      to: from === null ? line : steps[from].line,
      isDecision: DECISIONS.has(relation),
      step,
    }))
    .filter(({ from, to }) => from !== to);
}

/** `onAsk` gets the event of a step, `onLine` its line, and `onLight` the position of the step under the pointer. */
export function showSteps({ steps }, { asked, onAsk, onLine, onLight }) {
  const rows = steps.map(({ line, code, notes, event, relation }, i) => {
    const lit = { onpointerenter: () => onLight(i), onpointerleave: () => onLight(null) };
    const text = element('code', {}, code);
    const canAsk = event > 0 && event !== asked;
    return element(
      'li',
      { class: `step ${relation}`, ...lit },
      element(
        'button',
        { type: 'button', class: 'line', title: 'Show the line', onclick: () => onLine(line) },
        element('span', { class: 'unseen' }, 'Line '),
        line,
      ),
      element(
        'div',
        { class: 'told' },
        canAsk
          ? element(
              'button',
              { type: 'button', class: 'code', title: 'Why?', onclick: () => onAsk(event) },
              text,
            )
          : element('div', { class: 'code' }, text),
        notes.length > 0 && element('ul', {}, ...notes.map((note) => element('li', {}, note))),
      ),
    );
  });
  return element('ol', { class: 'steps' }, ...rows);
}
