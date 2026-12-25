// Every word comes back in capital letters. Why is the last one a function?
const cache = {};

function shout(word) {
  if (cache[word]) return cache[word];
  const result = word.toUpperCase();
  cache[word] = result;
  return result;
}

for (const word of ['tea', 'cake', 'constructor']) console.log(shout(word));
