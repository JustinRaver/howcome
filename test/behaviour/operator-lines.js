// Node reports the place of the operator, which can be on another line than the operands.
const text = 'text';
const big = 1n;
const nothing = undefined;
const fixed = 1;
for (const run of [
  () =>
    'a'
    in text,
  () =>
    big /* a comment */
    + 1,
  () => text
    instanceof big,
  () => {
    nothing.a
      = 1;
  },
  () => {
    fixed
      = 2;
  },
])
  try {
    run();
  } catch (error) {
    console.log(error.message, error.stack.split('\n')[1].match(/:(\d+:\d+)/)[1]);
  }
