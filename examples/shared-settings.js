// Only administrators get 500 rows. Why does a guest get them, too?
const defaults = { theme: 'light', limits: { perPage: 20 } };

function settingsFor(user) {
  const settings = { ...defaults, ...user.settings };
  if (user.isAdmin) settings.limits.perPage = 500;
  return settings;
}

const admin = settingsFor({ name: 'Ada', isAdmin: true });
const guest = settingsFor({ name: 'Guest', settings: { theme: 'dark' } });

console.log(`${admin.limits.perPage} rows for Ada`);
console.log(`${guest.limits.perPage} rows for a guest`);
