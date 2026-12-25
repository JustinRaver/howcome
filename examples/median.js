// In order, these are 2, 8, 9, 10 and 41. Why is the median not 9?
function median(numbers) {
  const sorted = [...numbers].sort();
  return sorted[Math.floor(sorted.length / 2)];
}

console.log(median([2, 10, 9, 41, 8]));
