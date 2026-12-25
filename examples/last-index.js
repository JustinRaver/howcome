// Four words, three of them numbers. Why does it count two?
const isNumber = /\d+/g;

function countNumbers(words) {
  let count = 0;
  for (const word of words) {
    if (isNumber.test(word)) count++;
  }
  return count;
}

const count = countNumbers(['12', '34', 'x', '56']);
if (count !== 3) throw new Error(`Found ${count} numbers`);
