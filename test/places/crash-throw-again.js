try {
  null.x;
} catch (e) {
  e.more = 1;
  throw e;
}
