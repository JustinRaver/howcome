function lastWord(text) {
  const words = text.split(' ');
  return words[words.length];
}

const title = 'the long way home';
console.log(lastWord(title).toUpperCase());
