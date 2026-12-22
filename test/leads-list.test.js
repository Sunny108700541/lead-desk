import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser } from './helpers.js';

// Wraps the database so every executed statement (all/get/run) is counted.
// In production each one is a ~10 ms network round trip.
function countingDb(db) {
  const counter = { n: 0 };
  const wrapped = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          const stmt = target.prepare(sql);
          return new Proxy(stmt, {
            get(s, p) {
              const v = s[p];
              if (typeof v !== 'function') return v;
              return (...args) => {
                if (p === 'all' || p === 'get' || p === 'run') counter.n += 1;
                return v.apply(s, args);
              };
            },
          });
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { wrapped, counter };
}

async function setup(t, leadCount) {
  const raw = openDb(':memory:');
  migrate(raw);
  addUser(raw, { id: 1, role: 'admin', team: 'sales' });
  addUser(raw, { id: 2, role: 'member', team: 'sales' });
  addUser(raw, { id: 3, role: 'member', team: 'sales' });
  const addLead = raw.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const addNote = raw.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < leadCount; i++) {
    const owner = [null, 2, 3][i % 3];
    const team = i % 4 === 0 ? 'accounts' : 'sales';
    const ts = new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString();
    const id = Number(addLead.run(`Lead ${i}`, `l${i}@x.example`, 'Hi', team, owner, ts).lastInsertRowid);
    for (let j = 0; j < i % 3; j++) addNote.run(id, 1, 'n', 'n');
  }
  const { wrapped, counter } = countingDb(raw);
  const app = createApp({ db: wrapped, mailer: createMailer(raw, { delayMs: 1 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    counter,
    async list(userId) {
      counter.n = 0;
      const res = await fetch(base + '/api/leads', { headers: { 'x-user-id': String(userId) } });
      return { status: res.status, body: await res.json(), queries: counter.n };
    },
  };
}

test('GET /api/leads query count does not grow with the number of leads', async (t) => {
  const small = await setup(t, 3);
  const big = await setup(t, 300);
  const a = await small.list(1);
  const b = await big.list(1);
  assert.equal(a.body.length, 3);
  assert.equal(b.body.length, 300);
  assert.equal(b.queries, a.queries, `3 leads: ${a.queries} queries, 300 leads: ${b.queries} queries`);
  // One query to load the user, one to load the list.
  assert.ok(b.queries <= 2, `expected at most 2 queries, got ${b.queries}`);
});

test('GET /api/leads keeps the response shape, order and access rules', async (t) => {
  const s = await setup(t, 12);
  const admin = await s.list(1);
  assert.equal(admin.status, 200);
  assert.equal(admin.body.length, 12);
  // newest first
  assert.equal(admin.body[0].name, 'Lead 11');
  const lead4 = admin.body.find((l) => l.name === 'Lead 4');
  const expectedKeys = [
    'id', 'name', 'email', 'phone', 'message', 'source', 'team', 'owner_id', 'submission_id', 'created_at',
    'owner_name', 'notes_count',
  ].sort();
  for (const row of admin.body) assert.deepEqual(Object.keys(row).sort(), expectedKeys);
  // Lead i has owner [null, 2, 3][i % 3] and i % 3 notes.
  assert.equal(lead4.owner_id, 2);
  assert.equal(lead4.owner_name, 'User 2');
  assert.equal(lead4.notes_count, 1);
  const lead0 = admin.body.find((l) => l.name === 'Lead 0');
  assert.equal(lead0.owner_name, null);
  assert.equal(lead0.notes_count, 0);
  const lead5 = admin.body.find((l) => l.name === 'Lead 5');
  assert.equal(lead5.owner_name, 'User 3');
  assert.equal(lead5.notes_count, 2);

  // Member 2 (sales): sales leads that are unassigned or assigned to them.
  const member = await s.list(2);
  const expected = admin.body
    .filter((l) => l.team === 'sales' && (l.owner_id === 2 || l.owner_id === null))
    .map((l) => l.id);
  assert.deepEqual(member.body.map((l) => l.id), expected);
  assert.ok(expected.length > 0);
});
