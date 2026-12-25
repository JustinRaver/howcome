// Runs one program and answers questions about it. The next program gets a new worker.
import { run } from './howcome.js';

// The program replaces some of the globals, so everything is taken before.
const post = postMessage.bind(self);
/** Each event takes 30 bytes, twice at the end. */
const EVENTS = 1e6;

let session;

addEventListener('message', async ({ data }) => {
  if ('source' in data) {
    try {
      session = await run(data.source, { name: 'program.js', events: EVENTS });
      const { printed, error, syntaxErrorAt } = session;
      post({ printed, error, syntaxErrorAt, places: session.places(), skipped: session.skipped() });
    } catch (error) {
      post({ bug: String(error?.stack ?? error) });
    }
    return;
  }
  const { id, ask, args } = data;
  try {
    const answer = ask === 'failure' ? session.failure : session[ask](...args);
    post(answer ? { id, answer } : { id, none: 'There is no recorded value in it.' });
  } catch (error) {
    post({ id, none: error.message });
  }
});
post({ isReady: true });
