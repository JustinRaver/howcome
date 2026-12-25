function createCounter() {
  let count = 0;
  const label = `count: ${count}`;
  return {
    increment() {
      count += 1;
    },
    label: () => label,
  };
}

const counter = createCounter();
counter.increment();
counter.increment();
if (counter.label() !== 'count: 2') throw new Error(`Label is "${counter.label()}"`);
