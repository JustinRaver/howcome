const { write } = process.stdout;
let captured = '';
process.stdout.write = (text) => {
  captured += text;
  process.stdout.write = write;
  return true;
};
console.log('one');
console.log('two');
console.log([captured], process.stdout.write === write);
