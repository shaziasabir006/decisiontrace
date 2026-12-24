import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './setup.js';

let t; before(async () => { t = await setup(55442); }); after(() => t?.teardown());
const broken = async () => (await t.owner.query('SELECT * FROM audit_first_broken()')).rows[0];
const admin = (sql, a) => t.db.asUser(t.U.admin, (q) => q.query(sql, a));

test('every change is recorded with person, reason and old/new values', async () => {
  const id = await t.completed();
  const { rows } = await admin('SELECT * FROM audit_log WHERE complaint_id = $1 ORDER BY seq', [id]);
  assert.deepEqual(rows.map((r) => r.action), ['submitted', 'assigned', 'in_progress', 'work_completed']);
  assert.equal(rows[3].actor_id, t.U.w1);
  assert.equal(rows[3].reason, 'Repaired it');
  assert.equal(rows[3].old_values.admin_status, 'in_progress');
  assert.equal(rows[3].new_values.verification, 'pending');
});

test('the app account cannot change, delete, clear or forge history', async () => {
  for (const sql of [`UPDATE audit_log SET reason = 'x'`, 'DELETE FROM audit_log', 'TRUNCATE audit_log',
    `INSERT INTO audit_log SELECT * FROM audit_log`, `SELECT write_audit(1,'fake',null,null,null)`,
    'ALTER TABLE audit_log DISABLE TRIGGER USER', 'DELETE FROM complaints']) {
    await assert.rejects(admin(sql), { code: '42501' }, sql);
  }
});

test('even the owner is refused by the append-only triggers', async () => {
  await assert.rejects(t.owner.query(`UPDATE audit_log SET reason = 'x'`), /append-only/);
  await assert.rejects(t.owner.query('TRUNCATE audit_log'), /append-only/);
});

test('a failed action leaves no history entry', async () => {
  const id = await t.submit();
  await assert.rejects(t.set(t.U.admin, id, `admin_status='closed'`, 'x'));
  assert.equal((await admin('SELECT 1 FROM audit_log WHERE complaint_id = $1', [id])).rowCount, 1);
});

test('many people writing at once still make one unbroken chain', async () => {
  await Promise.all(Array.from({ length: 24 }, (_, i) => t.submit(i % 2 ? t.U.s1 : t.U.s2)));
  assert.equal(await broken(), undefined);
});

test('tampering by someone who disables the triggers is detected', async () => {
  const tamper = async (sql) => {
    await t.owner.query('BEGIN');
    await t.owner.query('ALTER TABLE audit_log DISABLE TRIGGER USER');
    await t.owner.query(sql);
    const b = await broken();
    await t.owner.query('ROLLBACK');
    return b;
  };
  assert.equal((await tamper(`UPDATE audit_log SET reason = 'nothing happened' WHERE seq = 4`)).seq, 4);
  assert.equal((await tamper('DELETE FROM audit_log WHERE seq = 5')).seq, 6);
  assert.equal(await broken(), undefined);
  // Cutting off the end leaves a valid shorter chain, so only an outside checkpoint reveals it.
  const { rows: [cp] } = await admin('SELECT * FROM audit_checkpoint()');
  await t.owner.query('BEGIN');
  await t.owner.query('ALTER TABLE audit_log DISABLE TRIGGER USER');
  await t.owner.query('DELETE FROM audit_log WHERE seq = $1', [cp.seq]);
  assert.equal(await broken(), undefined);
  assert.equal((await t.owner.query('SELECT 1 FROM audit_log WHERE seq = $1 AND hash = $2', [cp.seq, cp.hash])).rowCount, 0);
  await t.owner.query('ROLLBACK');
});
