const double = (values) =>
  values.map((value) => {
    value * 2;
  });

const [first] = double([1, 2]);
console.log(first.toFixed(2));
