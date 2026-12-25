const e = new Error('x', { cause: new Error('y') });
if (1) {
  throw e;
}
