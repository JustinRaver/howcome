const P = (e) =>
  e.stack
    .split('\n')
    .slice(1)
    .filter((l) => l.includes('chains.js'))
    .map((l) => /(\d+:\d+)\)?$/.exec(l)[1]);
const boom = () => {
  console.log(P(new Error())[1]);
  return '';
};
const o = {
  boom,
  toString() {
    boom();
    return 'x';
  },
  n: { boom },
};
boom`x`;
o.boom`x`;
o?.boom();
o?.n.boom();
o.n?.boom();
o.boom?.();
boom?.();
const f = (v) => v;
`${f(1)}${o} ${f(1)}`;
