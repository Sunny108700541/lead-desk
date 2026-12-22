import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser } from './helpers.js';

// Users
const ADMIN = 1; // admin, sales
const SALES_MGR = 2; // manager, sales
const ACC_MGR = 3; // manager, accounts
const SALES_MEMBER = 4; // member, sales
const SALES_MEMBER_2 = 5; // member, sales
const ACC_MEMBER = 6; // member, accounts

// Leads (key -> team, owner)
const LEADS = {
  salesFree: ['sales', null],
  salesMine: ['sales', SALES_MEMBER],
  salesOther: ['sales', SALES_MEMBER_2],
  accFree: ['accounts', null],
  accOwned: ['accounts', ACC_MEMBER],
};

// Which leads each user may see.
const ALL = Object.keys(LEADS);
const VISIBLE = {
  [ADMIN]: ALL,
  [SALES_MGR]: ['salesFree', 'salesMine', 'salesOther'],
  [ACC_MGR]: ['accFree', 'accOwned'],
  [SALES_MEMBER]: ['salesFree', 'salesMine'],
  [SALES_MEMBER_2]: ['salesFree', 'salesOther'],
  [ACC_MEMBER]: ['accFree', 'accOwned'],
};
const NAMES = {
  [ADMIN]: 'admin',
  [SALES_MGR]: 'sales manager',
  [ACC_MGR]: 'accounts manager',
  [SALES_MEMBER]: 'sales member',
  [SALES_MEMBER_2]: 'sales member 2',
  [ACC_MEMBER]: 'accounts member',
};

async function setup(t) {
  const db = openDb(':memory:');
  migrate(db);
  addUser(db, { id: ADMIN, role: 'admin', team: 'sales' });
  addUser(db, { id: SALES_MGR, role: 'manager', team: 'sales' });
  addUser(db, { id: ACC_MGR, role: 'manager', team: 'accounts' });
  addUser(db, { id: SALES_MEMBER, role: 'member', team: 'sales' });
  addUser(db, { id: SALES_MEMBER_2, role: 'member', team: 'sales' });
  addUser(db, { id: ACC_MEMBER, role: 'member', team: 'accounts' });
  const ids = {};
  const add = db.prepare('INSERT INTO leads (name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?)');
  for (const [key, [team, owner]] of Object.entries(LEADS)) {
    ids[key] = Number(add.run(key, `${key}@x.example`, 'Hi', team, owner).lastInsertRowid);
  }
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 1 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, userId, { method = 'GET', body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-user-id': String(userId) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  const noteCount = (leadId) => db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = ?').get(leadId).n;
  return { ids, request, noteCount };
}

for (const user of Object.keys(VISIBLE).map(Number)) {
  test(`GET /api/leads as ${NAMES[user]} lists only in-scope leads`, async (t) => {
    const s = await setup(t);
    const res = await s.request('/api/leads', user);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map((l) => l.name).sort(), [...VISIBLE[user]].sort());
  });

  test(`GET /api/leads/:id as ${NAMES[user]} returns 404 for out-of-scope leads`, async (t) => {
    const s = await setup(t);
    for (const key of ALL) {
      const res = await s.request(`/api/leads/${s.ids[key]}`, user);
      const allowed = VISIBLE[user].includes(key);
      assert.equal(res.status, allowed ? 200 : 404, `${NAMES[user]} -> ${key}`);
      if (allowed) assert.equal(res.body.name, key);
      else assert.deepEqual(Object.keys(res.body), ['error']);
    }
  });

  test(`POST /api/leads/:id/notes as ${NAMES[user]} returns 404 and writes nothing for out-of-scope leads`, async (t) => {
    const s = await setup(t);
    for (const key of ALL) {
      const res = await s.request(`/api/leads/${s.ids[key]}/notes`, user, { method: 'POST', body: { text: 'note' } });
      const allowed = VISIBLE[user].includes(key);
      assert.equal(res.status, allowed ? 201 : 404, `${NAMES[user]} -> ${key}`);
      assert.equal(s.noteCount(s.ids[key]), allowed ? 1 : 0, `${NAMES[user]} -> ${key} note count`);
    }
  });
}

test('lead routes need a signed-in user', async (t) => {
  const s = await setup(t);
  for (const [path, opts] of [
    ['/api/leads', {}],
    [`/api/leads/${s.ids.salesFree}`, {}],
    [`/api/leads/${s.ids.salesFree}/notes`, { method: 'POST', body: { text: 'x' } }],
  ]) {
    assert.equal((await s.request(path, 999, opts)).status, 401, path);
  }
});

test('a lead that does not exist is 404 for every role', async (t) => {
  const s = await setup(t);
  for (const user of Object.keys(VISIBLE).map(Number)) {
    assert.equal((await s.request('/api/leads/99999', user)).status, 404);
    assert.equal((await s.request('/api/leads/99999/notes', user, { method: 'POST', body: { text: 'x' } })).status, 404);
  }
});
