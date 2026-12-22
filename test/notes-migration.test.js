import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { openDb, migrate } from '../server/db.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'server', 'migrations');
const PRODUCTION_MIGRATIONS = ['001_init.sql', '002_notes.sql', '003_notes_content.sql'];

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('notes written before migration 003 keep their text after the remaining migrations', (t) => {
  // Bring a database to the state production is in: only 001-003 applied.
  const dir = tempDir(t);
  for (const f of PRODUCTION_MIGRATIONS) copyFileSync(join(MIGRATIONS, f), join(dir, f));
  const db = openDb(':memory:');
  assert.deepEqual(migrate(db, dir), PRODUCTION_MIGRATIONS);

  // Old-style note: only `body` set, as the old app and the seed wrote it. 003 left `content` NULL.
  db.exec(`INSERT INTO users (id, name, email, role, team) VALUES (1, 'A', 'a@x.example', 'admin', 'sales')`);
  db.exec(`INSERT INTO leads (id, name, email, message) VALUES (1, 'L', 'l@x.example', 'Hi')`);
  db.prepare('INSERT INTO notes (id, lead_id, author_id, body) VALUES (?, 1, 1, ?)').run(1, 'Old note text');
  // Newer note: written by the current app after 003, then edited so `content` differs from `body`.
  db.prepare('INSERT INTO notes (id, lead_id, author_id, body, content) VALUES (?, 1, 1, ?, ?)').run(
    2,
    'first draft',
    'Edited newer text',
  );

  const ran = migrate(db); // every migration after 003
  assert.ok(ran.length > 0, 'expected at least one new migration to run');
  assert.ok(ran.every((f) => !PRODUCTION_MIGRATIONS.includes(f)));

  const notes = db.prepare('SELECT id, body, content FROM notes ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepEqual(notes, [
    { id: 1, body: 'Old note text', content: 'Old note text' },
    { id: 2, body: 'first draft', content: 'Edited newer text' },
  ]);
});

test('seed writes note text to the content column', (t) => {
  const dir = tempDir(t);
  const dbPath = join(dir, 'seed.db');
  execFileSync(process.execPath, ['server/seed.js'], {
    cwd: ROOT,
    env: { ...process.env, DB_PATH: dbPath },
    stdio: 'ignore',
  });
  const db = openDb(dbPath);
  const { total, empty } = db
    .prepare("SELECT COUNT(*) AS total, SUM(content IS NULL OR content = '') AS empty FROM notes")
    .get();
  db.close(); // close before the temp dir is removed (Windows locks open files)
  assert.ok(total > 0);
  assert.equal(empty, 0, `${empty} of ${total} seeded notes have no content`);
});
