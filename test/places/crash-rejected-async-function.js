const a = async () => {
  throw new RangeError('c');
};
a();
