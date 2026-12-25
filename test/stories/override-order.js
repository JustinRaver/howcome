const defaults = { theme: 'light', size: 12 };
const saved = Object.fromEntries([['theme', 'dark']]);
const options = Object.assign({}, saved, defaults);

if (options.theme !== 'dark') throw new Error(`Theme is ${options.theme}`);
