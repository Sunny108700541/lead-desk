import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'migrations');

async function listen(t, db) {
  // The mailer delay makes the requests overlap, like a slow email provider.
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 20 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (body) => {
    const res = await fetch(base + '/api/leads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
}

const FORM = { name: 'Priya', email: 'priya@mail.example', message: 'Please call me', submission_id: 'sub-123' };
const counts = (db) => ({
  leads: db.prepare('SELECT COUNT(*) AS n FROM leads').get().n,
  emails: db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n,
});

test('concurrent taps on Send across two server copies create one lead and one email', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  const copyA = await listen(t, db);
  const copyB = await listen(t, db);
  const results = await Promise.all([copyA(FORM), copyB(FORM), copyA(FORM), copyB(FORM), copyA(FORM)]);
  for (const r of results) assert.ok(r.status === 200 || r.status === 201, `status ${r.status}`);
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1, 'every response has the same lead id');
  assert.deepEqual(counts(db), { leads: 1, emails: 1 });
});

test('a repeated request returns the existing lead without a second email', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  const post = await listen(t, db);
  const first = await post(FORM);
  const second = await post(FORM);
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.id, first.body.id);
  assert.deepEqual(counts(db), { leads: 1, emails: 1 });
});

test('different submission ids, or no submission id, still create separate leads', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  const post = await listen(t, db);
  await post(FORM);
  await post({ ...FORM, submission_id: 'sub-456' });
  await post({ ...FORM, submission_id: undefined });
  await post({ ...FORM, submission_id: undefined });
  assert.deepEqual(counts(db), { leads: 4, emails: 4 });
});

test('the new migration works when production already has duplicate submission ids', (t) => {
  // Production state: everything up to the last migration before the unique index.
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of readdirSync(MIGRATIONS).filter((f) => f < '006')) copyFileSync(join(MIGRATIONS, f), join(dir, f));
  const db = openDb(':memory:');
  migrate(db, dir);
  const add = db.prepare('INSERT INTO leads (name, email, message, submission_id) VALUES (?, ?, ?, ?)');
  add.run('A', 'a@x.example', 'm', 'dup-1');
  add.run('A again', 'a@x.example', 'm', 'dup-1');
  add.run('A third', 'a@x.example', 'm', 'dup-1');
  add.run('B', 'b@x.example', 'm', 'unique-1');
  add.run('C', 'c@x.example', 'm', null);
  add.run('D', 'd@x.example', 'm', null);

  const ran = migrate(db);
  assert.ok(ran.length > 0, 'expected a new migration to run');

  const rows = db.prepare('SELECT name, submission_id FROM leads ORDER BY id').all().map((r) => ({ ...r }));
  assert.equal(rows.length, 6, 'no leads deleted');
  assert.equal(rows[0].submission_id, 'dup-1', 'the first lead keeps its submission id');
  assert.notEqual(rows[1].submission_id, 'dup-1');
  assert.notEqual(rows[2].submission_id, 'dup-1');
  assert.notEqual(rows[1].submission_id, rows[2].submission_id);
  assert.equal(rows[3].submission_id, 'unique-1');
  assert.equal(rows[4].submission_id, null);
  assert.equal(rows[5].submission_id, null);
  // The unique index is now in place.
  assert.throws(() => add.run('E', 'e@x.example', 'm', 'unique-1'), /UNIQUE/);
});
