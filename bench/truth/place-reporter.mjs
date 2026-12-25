// Loaded into the plain run: collects the values that every expression of the programs had.
import { writeFileSync } from 'node:fs';
import { show } from './reference.mjs';

const MOST = 20;
const reports = {};

globalThis.__places = (name) => {
  const places = (reports[name] = {});
  const value = (range, value) => {
    const place = (places[range] ??= { count: 0, last: [] });
    place.count++;
    place.last.push({ long: show(value, 100), short: show(value, 60) });
    if (place.last.length > MOST) place.last.shift();
    return value;
  };
  return {
    value,
    before(result, range, look) {
      value(range, look());
      return result;
    },
    stored(range, target, stored) {
      value(target, stored);
      return value(range, stored);
    },
    updated(range, target, result, now) {
      value(target, now);
      return value(range, result);
    },
  };
};
process.on('exit', () => writeFileSync('places.json', JSON.stringify(reports)));
