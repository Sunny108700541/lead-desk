process.env.TZ = 'UTC'; // Lambda default; must be set before any Date is used
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { digestWindow, runDigest } from '../server/lib/digest.js';

// 09:00 IST on 11 March 2025. The digest covers 10 March IST.
const NOW = new Date('2025-03-11T03:30:00Z');

test('test runs with server timezone UTC', () => {
  assert.equal(new Date().getTimezoneOffset(), 0);
});

test('digestWindow is the full IST day when the server is in UTC', () => {
  const { ymd, start, end } = digestWindow(NOW);
  assert.equal(ymd, '2025-03-10');
  assert.equal(start.toISOString(), '2025-03-09T18:30:00.000Z');
  assert.equal(end.toISOString(), '2025-03-10T18:29:59.999Z');
});

test('digest includes 00:30 IST and 23:30 IST leads, excludes leads just outside', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const add = db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)');
  add.run('early', 'a@x.example', 'm', 'sales', '2025-03-09T19:00:00.000Z'); // 00:30 IST on 10th
  add.run('late', 'b@x.example', 'm', 'sales', '2025-03-10T18:00:00.000Z'); // 23:30 IST on 10th
  add.run('before', 'c@x.example', 'm', 'sales', '2025-03-09T18:29:59.000Z'); // 23:59:59 IST on 9th
  add.run('after', 'd@x.example', 'm', 'sales', '2025-03-10T18:30:00.000Z'); // 00:00 IST on 11th
  const mailer = { send: async () => {} };
  const res = await runDigest(db, mailer, NOW);
  assert.deepEqual(res.leads.map((l) => l.name), ['early', 'late']);
});
