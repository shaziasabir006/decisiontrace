import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './setup.js';

let t; before(async () => { t = await setup(55441); }); after(() => t?.teardown());
const rule = (p, re = /./) => assert.rejects(p, (e) => { assert.ok(['DT001', '23514'].includes(e.code), `${e.code} ${e.message}`); assert.match(e.message, re); return true; });

test('normal path: submitted to student-confirmed to closed', async () => {
  const id = await t.completed();
  assert.equal((await t.get(id)).verification, 'pending');
  await t.set(t.U.s1, id, `verification='fixed'`);
  assert.equal((await t.get(id)).admin_status, 'work_completed'); // confirming does not close
  await t.set(t.U.admin, id, `admin_status='closed'`, 'Confirmed');
  const c = await t.get(id);
  assert.deepEqual([c.admin_status, c.verification], ['closed', 'fixed']);
});

test('steps cannot be skipped', async () => {
  const id = await t.submit();
  await rule(t.set(t.U.admin, id, `admin_status='closed'`, 'x'), /Not allowed/);
  await t.flow.assign(id);
  await rule(t.flow.complete(id), /Not allowed/);
});

test('admin cannot close while the student has not answered', async () => {
  const id = await t.completed();
  await rule(t.set(t.U.admin, id, `admin_status='closed'`, 'done'), /valid_status_pair/);
});

test('staff and admin cannot confirm for the student', async () => {
  const id = await t.completed();
  await rule(t.set(t.U.w1, id, `verification='fixed'`), /Not allowed/);
  await rule(t.set(t.U.admin, id, `verification='fixed'`), /Not allowed/);
});

test('another student cannot see or confirm the complaint', async () => {
  const id = await t.completed();
  await assert.rejects(t.set(t.U.s2, id, `verification='fixed'`), /row not visible/);
});

test('staff only work on complaints assigned to them', async () => {
  const id = await t.submit(); await t.flow.assign(id);
  await assert.rejects(t.flow.start(id, t.U.w2), /row not visible/);
  await assert.rejects(t.flow.start(id, t.U.sup), /row not visible/); // supervisor may look, not act
  await rule(t.flow.assign(id, t.U.it, 'move'), /responsible department/);
});

test('reasons are required', async () => {
  const id = await t.submit(); await t.flow.assign(id); await t.flow.start(id);
  await rule(t.flow.complete(id, t.U.w1, '  '), /reason/);
  await t.flow.complete(id);
  await rule(t.set(t.U.s1, id, `verification='not_fixed', admin_status='follow_up'`), /reason/);
});

test('not fixed returns for follow-up and starts a new round', async () => {
  const id = await t.completed();
  await rule(t.set(t.U.s1, id, `verification='not_fixed'`, 'Still broken'), /valid_status_pair/); // must go to follow-up
  await t.set(t.U.s1, id, `verification='not_fixed', admin_status='follow_up'`, 'Still broken');
  assert.equal((await t.get(id)).round, 2);
  await t.flow.start(id); await t.flow.complete(id);
  await t.set(t.U.s1, id, `verification='fixed'`);
  await rule(t.set(t.U.s1, id, `verification='not_fixed', admin_status='follow_up'`, 'again'), /Not allowed/);
});

test('late answer: no response and closed can still be reopened by the student', async () => {
  const id = await t.completed();
  await t.set('system', id, `verification='no_response'`);
  await t.set(t.U.admin, id, `admin_status='closed'`, 'No reply');
  assert.equal((await t.get(id)).verification, 'no_response');
  await t.set(t.U.s1, id, `verification='not_fixed', admin_status='follow_up'`, 'I was away, not fixed');
  assert.equal((await t.get(id)).admin_status, 'follow_up');
});

test('the app cannot edit the original complaint or deadlines', async () => {
  const id = await t.submit();
  for (const sql of [`title='Changed title'`, `student_id=2`, `round=9`, `verify_due_at=now()`]) {
    await assert.rejects(t.set(t.U.admin, id, sql), { code: '42501' });
  }
});

test('two opposite answers at the same moment: only one wins', async () => {
  const id = await t.completed();
  const r = await Promise.allSettled([
    t.set(t.U.s1, id, `verification='fixed'`),
    t.set(t.U.s1, id, `verification='not_fixed', admin_status='follow_up'`, 'no')]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
});

test('no identity means no access', async () => {
  await t.submit();
  assert.equal((await t.db.asUser(null, (q) => q.query('SELECT * FROM complaints'))).rowCount, 0);
  await t.owner.query('UPDATE users SET active = false WHERE id = 2');
  await assert.rejects(t.submit(t.U.s2));
  await t.owner.query('UPDATE users SET active = true WHERE id = 2');
});
