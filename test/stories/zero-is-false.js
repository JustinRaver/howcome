function merge(defaults, own) {
  const result = { ...defaults };
  for (const key in own) {
    if (own[key]) result[key] = own[key];
  }
  return result;
}

const settings = merge({ retries: 3, timeout: 1000 }, { retries: 0, timeout: 50 });
if (settings.retries !== 0) throw new Error(`There are ${settings.retries} retries`);
