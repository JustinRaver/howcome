class E extends Error {
  constructor() {
    super('m');
    this.name = 'E';
  }
}
function make() {
  return new E();
}

throw make();
