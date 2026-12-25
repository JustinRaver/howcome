const defaults = { retries: 3, tags: [] };

function createJob(name) {
  const job = { ...defaults, name };
  job.tags.push(name);
  return job;
}

const first = createJob('mail');
const second = createJob('backup');
if (second.tags.length !== 1) throw new Error(`${second.name} has tags ${second.tags}`);
