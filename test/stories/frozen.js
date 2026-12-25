const defaults = Object.freeze({ port: 80, host: 'localhost' });

function configure(settings, own) {
  return Object.keys(own).reduce((result, key) => ((result[key] = own[key]), result), settings);
}

const { port } = configure(defaults, { port: 8080 });
if (port !== 8080) throw new Error(`The port is ${port}`);
