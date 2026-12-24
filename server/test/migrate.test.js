import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { startLocalPg } from '../local-pg.js';
import { migrate } from '../src/migrate.js';

test('setup refuses a database that belongs to another project', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-test-'));
  const local = await startLocalPg({ dir: path.join(root, 'd'), port: 55445 });
  const c = new pg.Client({ connectionString: local.url });
  try {
    await c.connect();
    await c.query('CREATE TABLE students (id int)');
    await assert.rejects(migrate(local.url, 'p'), /already has other tables \(students\)/);
    assert.equal((await c.query(`SELECT 1 FROM pg_roles WHERE rolname = 'dt_app'`)).rowCount, 0);
    await c.query('DROP TABLE students');
    assert.equal(await migrate(local.url, 'p'), 'schema created');
    assert.equal(await migrate(local.url, 'p'), 'already up to date');
  } finally {
    await c.end(); await local.stop(); fs.rmSync(root, { recursive: true, force: true });
  }
});
