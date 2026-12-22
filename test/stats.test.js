process.env.TZ = 'UTC'; // Lambda default
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

async function listen(t, db, clock) {
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 1 }), clock });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  return {
    stats: async () => (await fetch(base + '/api/stats')).json(),
    post: (n) =>
      fetch(base + '/api/leads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: n, email: `${n}@x.example`, message: 'Hi' }),
      }),
  };
}

test('two app instances sharing one database report the same count', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  const a = await listen(t, db);
  const b = await listen(t, db); // a second Lambda copy
  assert.equal((await a.post('one')).status, 201);
  assert.equal((await b.post('two')).status, 201);
  assert.deepEqual(await a.stats(), { leadsToday: 2 });
  assert.deepEqual(await b.stats(), { leadsToday: 2 });
  // A fresh copy that never saw a POST (cold start) must not show zero.
  const c = await listen(t, db);
  assert.deepEqual(await c.stats(), { leadsToday: 2 });
});

test('count covers the IST day: midnight boundary, server in UTC', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  const add = db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)');
  add.run('before', 'a@x.example', 'm', 'sales', '2025-03-09T18:29:59.999Z'); // 23:59:59 IST on 9th
  add.run('start', 'b@x.example', 'm', 'sales', '2025-03-09T18:30:00.000Z'); // 00:00 IST on 10th
  add.run('end', 'c@x.example', 'm', 'sales', '2025-03-10T18:29:59.999Z'); // 23:59:59 IST on 10th
  add.run('next', 'd@x.example', 'm', 'sales', '2025-03-10T18:30:00.000Z'); // 00:00 IST on 11th
  // 23:45 IST on 10th = 18:15 UTC on 10th
  const day10 = await listen(t, db, () => new Date('2025-03-10T18:15:00Z'));
  assert.deepEqual(await day10.stats(), { leadsToday: 2 });
  // 00:15 IST on 11th = 18:45 UTC on 10th, the same UTC date but a new IST day
  const day11 = await listen(t, db, () => new Date('2025-03-10T18:45:00Z'));
  assert.deepEqual(await day11.stats(), { leadsToday: 1 });
});
