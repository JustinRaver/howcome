// The visitor has typed "cat" last. Why does the page show results for "ca"?
let shown = null;

async function load(text, delay) {
  await new Promise((resolve) => setTimeout(resolve, delay));
  return `results for ${text}`;
}

async function search(text, delay) {
  const results = await load(text, delay);
  shown = results;
}

search('ca', 60); // the first answer takes longer
search('cat', 20);
setTimeout(() => console.log(shown), 100);
