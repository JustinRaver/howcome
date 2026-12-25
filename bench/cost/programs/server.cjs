// A web server: 1,000 requests to an express application over a local socket.
const { join } = require('node:path');
const express = require(join(process.env.LIBRARIES, 'express'));

const app = express();
const notes = new Map();
app.use(express.json());
app.post('/notes', (req, res) => {
  const note = { id: notes.size + 1, text: req.body.text.trim() };
  notes.set(note.id, note);
  res.status(201).json(note);
});
app.get('/notes/:id', (req, res) => {
  const note = notes.get(Number(req.params.id));
  if (note) res.json(note);
  else res.status(404).json({ error: 'no such note' });
});

const server = app.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}/notes`;
  const counts = {};
  for (let i = 1; i <= 500; i++) {
    const body = JSON.stringify({ text: ` note ${i} ` });
    const created = await fetch(base, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });
    const found = await fetch(`${base}/${i % 10 ? i : i + 1000}`);
    for (const { status } of [created, found]) counts[status] = (counts[status] ?? 0) + 1;
    await Promise.all([created.text(), found.text()]);
  }
  console.log(counts);
  server.close();
  server.closeAllConnections();
});
