function median(values) {
  const sorted = [...values].sort();
  return sorted[Math.floor(sorted.length / 2)];
}

const result = median([5, 100, 20, 1, 9]);
if (result !== 9) throw new Error(`The median is ${result}`);
