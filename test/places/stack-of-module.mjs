const f = async () => {
  await null;
  throw new Error('late');
};
try {
  await f();
} catch (e) {
  console.log(e.stack);
}
[1].map(() => {
  console.log(new Error('é').stack);
});
null.x;
