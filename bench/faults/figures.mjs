const median = (numbers) => numbers.sort((x, y) => x - y)[Math.floor(numbers.length / 2)] ?? 0;

/** What a list of judged faults shows: in how many percent the faulty line was found, and how long answers are. */
export function figures(list) {
  const percent = (key) => (100 * list.filter((one) => one[key]).length) / Math.max(1, list.length);
  const middle = (key) => median(list.map((one) => one[key] ?? 0));
  return {
    all: list.length,
    full: percent('full'),
    short: percent('short'),
    stack: percent('stack'),
    rows: middle('rows'),
    slice: middle('slice'),
    executed: middle('executed'),
    seconds: middle('seconds'),
  };
}
