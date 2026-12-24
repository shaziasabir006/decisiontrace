import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { startLocalPg } from '../local-pg.js';
import { migrate, appUrl } from '../src/migrate.js';
import { createDb } from '../src/db.js';

// Each test file gets its own throwaway database server.
export async function setup(port) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-test-'));
  const local = await startLocalPg({ dir: path.join(root, 'd'), port });
  try { return await prepare(root, local); }
  catch (e) { await local.stop(); throw e; } // never leave a server running
}

async function prepare(root, local) {
  await migrate(local.url, 'app-pass');
  const owner = new pg.Client({ connectionString: local.url });
  await owner.connect();
  const url = appUrl(local.url, 'app-pass');
  const db = createDb(url);
  await owner.query(`
    INSERT INTO departments (name) VALUES ('Maintenance'), ('IT');
    INSERT INTO users (name, email, password_hash, role, department_id) VALUES
      ('Student One','s1@x.pk','x','student',null), ('Student Two','s2@x.pk','x','student',null),
      ('Staff One','w1@x.pk','x','staff',1), ('Staff Two','w2@x.pk','x','staff',1),
      ('IT Staff','it@x.pk','x','staff',2), ('Supervisor','sup@x.pk','x','staff',1), ('Admin','a@x.pk','x','admin',null);
    UPDATE departments SET supervisor_id = 6 WHERE id = 1;
    INSERT INTO categories (name, department_id, action_hours) VALUES ('Electrical',1,48), ('Computers',2,48);`);
  const U = { s1: 1, s2: 2, w1: 3, w2: 4, it: 5, sup: 6, admin: 7 };
  const submit = async (who = U.s1) => (await db.asUser(who, (q) => q.query(
    `INSERT INTO complaints (student_id, category_id, title, description, location)
     VALUES ($1, 1, 'Broken fan', 'The fan does not work', 'Room 1') RETURNING id`, [who]))).rows[0].id;
  const set = (who, id, sql, reason = '') => {
    const work = async (q) => {
      const r = await q.query(`UPDATE complaints SET ${sql} WHERE id = $1`, [id]);
      if (!r.rowCount) throw new Error('row not visible');
    };
    return who === 'system' ? db.asSystem(work) : db.asUser(who, work, reason);
  };
  const get = async (id) => (await owner.query('SELECT * FROM complaints WHERE id = $1', [id])).rows[0];
  const flow = {
    assign: (id, w = U.w1, r = '') => set(U.admin, id, `admin_status='assigned', assigned_to=${w}`, r),
    start: (id, w = U.w1) => set(w, id, `admin_status='in_progress'`),
    complete: (id, w = U.w1, r = 'Repaired it') => set(w, id, `admin_status='work_completed', verification='pending'`, r),
  };
  const completed = async (who) => { const id = await submit(who); await flow.assign(id); await flow.start(id); await flow.complete(id); return id; };
  // Moves deadlines into the past, which only the owner can do.
  const age = async (id, sql) => {
    await owner.query('ALTER TABLE complaints DISABLE TRIGGER USER');
    await owner.query(`UPDATE complaints SET ${sql} WHERE id = $1`, [id]);
    await owner.query('ALTER TABLE complaints ENABLE TRIGGER USER');
  };
  const teardown = async () => {
    await db.close(); await owner.end(); await local.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  return { db, owner, url, U, submit, set, get, flow, completed, age, teardown };
}
