// A small editor for JavaScript: a plain text field with colours, line numbers and arrows behind it.
const WORDS =
  'async|await|break|case|catch|class|const|continue|default|delete|do|else|export|extends|finally|for|from|function|get|if|import|in|instanceof|let|new|of|return|set|static|super|switch|this|throw|try|typeof|var|void|while|with|yield';
const TOKENS = new RegExp(
  [
    '(?<comment>\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))',
    '(?<string>"(?:\\\\.|[^"\\\\\\n])*"?|\'(?:\\\\.|[^\'\\\\\\n])*\'?|`(?:\\\\[\\s\\S]|[^`\\\\])*`?)',
    '(?<pattern>(?<=(?:^|[=(,:\\[!&|?{};>]|\\breturn)[ \\t]*)\\/(?![*\\/])(?:\\\\.|\\[(?:\\\\.|[^\\]\\\\\\n])*\\]|[^\\/\\\\\\n\\[])+\\/[a-z]*)',
    '(?<number>(?<![\\w$.])\\d[\\w.]*)',
    `(?<keyword>(?<![\\w$.])(?:${WORDS})(?![\\w$]))`,
    '(?<constant>(?<![\\w$.])(?:true|false|null|undefined|NaN|Infinity)(?![\\w$]))',
  ].join('|'),
  'gm',
);
const SVG = 'http://www.w3.org/2000/svg';
/** The space for arrows, and how far an arrow goes to the left, in pixels. */
const SPACE = 44;
const SHORTEST = 9;
const LONGEST = 36;

function paint(code) {
  const parts = [];
  let at = 0;
  for (const match of code.matchAll(TOKENS)) {
    const span = document.createElement('span');
    span.className = Object.keys(match.groups).find((name) => match.groups[name] !== undefined);
    span.textContent = match[0];
    parts.push(code.slice(at, match.index), span);
    at = match.index + match[0].length;
  }
  parts.push(code.slice(at), '\n');
  return parts;
}

function svg(tag, attributes) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

/** The offset of a place that is counted from 1, as line and column. */
export function offsetOf(text, line, column) {
  let start = 0;
  for (let i = 1; i < line; i++) start = text.indexOf('\n', start) + 1;
  return start + column - 1;
}

/**
 * `onChange` is called when the text has changed, `onPoint` with an offset when somebody has clicked on the code without
 * selecting anything or has pressed Ctrl-Enter, and `onLine` when somebody has clicked on the number of a line.
 */
export function createEditor(root, { onChange, onPoint, onLine }) {
  const field = root.querySelector('textarea');
  const back = root.querySelector('.paint');
  const numbers = root.querySelector('.numbers');
  const rows = root.querySelector('.rows');
  const arrows = root.querySelector('.arrows');
  const text = root.querySelector('.text');
  const scroll = root.querySelector('.scroll');

  const lineAt = (number) => numbers.children[number - 1];

  function clear() {
    arrows.replaceChildren();
    text.querySelectorAll('.range').forEach((mark) => mark.remove());
  }

  function draw() {
    clear();
    back.replaceChildren(...paint(field.value));
    const count = field.value.split('\n').length;
    for (const list of [numbers, rows])
      list.replaceChildren(...Array.from({ length: count }, () => document.createElement('span')));
    for (let i = 0; i < count; i++) numbers.children[i].textContent = i + 1;
  }

  /** Keeps what the browser knows for undo, which a change of `value` would throw away. */
  function insert(added) {
    if (!document.execCommand?.('insertText', false, added)) {
      field.setRangeText(added, field.selectionStart, field.selectionEnd, 'end');
      field.dispatchEvent(new Event('input'));
    }
  }

  field.addEventListener('input', () => {
    draw();
    onChange();
  });
  field.addEventListener('click', ({ clientX, clientY }) => {
    const offset = offsetAt(clientX, clientY);
    if (field.selectionStart === field.selectionEnd && offset !== null) onPoint(offset);
  });
  numbers.addEventListener('click', ({ target }) => {
    const index = [...numbers.children].indexOf(target);
    if (index >= 0) onLine(index + 1);
  });

  field.addEventListener('keydown', (event) => {
    // Tab indents. After Escape it moves the focus, as everywhere else.
    if (event.key === 'Escape') field.dataset.leaving = 'yes';
    else if (event.key !== 'Tab') delete field.dataset.leaving;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) onPoint(field.selectionStart);
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key === 'Tab' && !field.dataset.leaving) {
      event.preventDefault();
      insert('  ');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const line = field.value.slice(0, field.selectionStart).split('\n').at(-1);
      insert(`\n${line.match(/^ */)[0]}${/[({[]\s*$/.test(line) ? '  ' : ''}`);
    }
  });

  function rangeOf(start, end) {
    const range = document.createRange();
    const walker = document.createTreeWalker(back, NodeFilter.SHOW_TEXT);
    for (let at = 0, node = walker.nextNode(); node; at += node.length, node = walker.nextNode()) {
      if (start >= at && start < at + node.length) range.setStart(node, start - at);
      if (end > at && end <= at + node.length) range.setEnd(node, end - at);
    }
    return range;
  }

  /** The character at a place on the screen, or null. A field that is read-only has no cursor on a phone. */
  function offsetAt(x, y) {
    const lines = field.value.split('\n');
    const line = [...numbers.children].findIndex((one) => {
      const { top, bottom } = one.getBoundingClientRect();
      return top <= y && y < bottom;
    });
    if (line < 0) return null;
    const start = lines.slice(0, line).reduce((sum, { length }) => sum + length + 1, 0);
    let [low, high] = [0, lines[line].length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rangeOf(start, start + middle + 1).getBoundingClientRect().right <= x) low = middle + 1;
      else high = middle;
    }
    return low < lines[line].length ? start + low : null;
  }

  /** An arrow at the left of the line numbers. Two that meet at a line do not touch each other. */
  function arrow({ from, to, isDecision, step }) {
    const middle = (line) => lineAt(line).offsetTop + lineAt(line).offsetHeight / 2;
    const down = to > from ? 1 : -1;
    const start = middle(from) + 3 * down;
    const end = middle(to) - 3 * down;
    const x = SPACE - 3;
    const reach = x - Math.min(LONGEST, SHORTEST + 3 * Math.abs(to - from));
    const group = svg('g', { class: isDecision ? 'arrow decision' : 'arrow', 'data-step': step });
    group.append(
      svg('path', { d: `M${x} ${start} C${reach} ${start} ${reach} ${end} ${x - 2} ${end}` }),
      svg('path', { class: 'tip', d: `M${x - 5} ${end - 3.5} L${x} ${end} L${x - 5} ${end + 3.5}` }),
    );
    return group;
  }

  return {
    field,
    get text() {
      return field.value;
    },
    set text(value) {
      field.value = value;
      draw();
      scroll.scrollTo(0, 0);
    },
    /** Gives a line a class, by its number, and takes the class from all others. */
    tag(name, lines) {
      for (const list of [numbers, rows]) {
        for (const line of list.querySelectorAll(`.${name}`)) line.classList.remove(name);
        for (const line of lines) list.children[line - 1]?.classList.add(name);
      }
    },
    /** Every arrow has the number of its step, for `light`. The text can be shorter than when the answer was made. */
    connect(list) {
      arrows.setAttribute('width', SPACE);
      arrows.setAttribute('height', numbers.offsetHeight);
      arrows.replaceChildren(...list.filter(({ from, to }) => lineAt(from) && lineAt(to)).map(arrow));
    },
    light(step) {
      arrows.classList.toggle('some', step !== null);
      for (const one of arrows.children) one.classList.toggle('lit', one.dataset.step === String(step));
    },
    /** Marks the code between two offsets. */
    select(start, end) {
      text.querySelectorAll('.range').forEach((mark) => mark.remove());
      if (start === null) return;
      const box = text.getBoundingClientRect();
      for (const { left, top, width, height } of rangeOf(start, end).getClientRects()) {
        if (width === 0) continue;
        const mark = document.createElement('span');
        mark.className = 'range';
        mark.style.cssText = `left:${left - box.left}px;top:${top - box.top}px;width:${width}px;height:${height}px`;
        back.before(mark);
      }
    },
    /** Shows a line if it is out of sight. */
    show(line) {
      const at = lineAt(line)?.getBoundingClientRect();
      if (!at) return;
      const box = scroll.getBoundingClientRect();
      if (at.top < box.top || at.bottom > box.bottom)
        scroll.scrollBy({ top: at.top - box.top - box.height / 3 });
      scroll.scrollIntoView({ block: 'nearest' });
    },
  };
}
