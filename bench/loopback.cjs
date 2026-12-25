// The test suites open servers on any free port of all addresses, and connect to 127.0.0.1. When another program has the
// same port on 127.0.0.1, that one answers. A server on 127.0.0.1 itself never gets a port that is taken.
const { Server } = require('node:net');
const { listen } = Server.prototype;
Server.prototype.listen = function (...args) {
  const [port = 0, callback] = args;
  if (port !== 0 || args.length > 2 || (callback && typeof callback !== 'function'))
    return listen.apply(this, args);
  if (callback) this.once('listening', callback);
  // The public ways to name an address are asynchronous, and the tests ask for the port at once.
  this._listen2('127.0.0.1', 0, 4);
  return this;
};
