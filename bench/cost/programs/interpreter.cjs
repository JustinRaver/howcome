// A tokenizer, parser and interpreter for arithmetic, run on 4,000 expressions.
class Parser {
  constructor(text) {
    this.tokens = text.match(/\d+|[-+*/()]/g);
    this.at = 0;
  }
  sum() {
    let left = this.product();
    while (this.tokens[this.at] === '+' || this.tokens[this.at] === '-') {
      left = { operator: this.tokens[this.at++], left, right: this.product() };
    }
    return left;
  }
  product() {
    let left = this.atom();
    while (this.tokens[this.at] === '*' || this.tokens[this.at] === '/') {
      left = { operator: this.tokens[this.at++], left, right: this.atom() };
    }
    return left;
  }
  atom() {
    const token = this.tokens[this.at++];
    if (token !== '(') return { value: Number(token) };
    const inner = this.sum();
    this.at++;
    return inner;
  }
}

const operators = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b };
const evaluate = (node) =>
  'value' in node ? node.value : operators[node.operator](evaluate(node.left), evaluate(node.right));

let sum = 0;
for (let i = 1; i <= 4000; i++) sum += evaluate(new Parser(`(${i} + 3) * 2 - ${i} / (1 + ${i % 9})`).sum());
console.log(sum.toFixed(3));
