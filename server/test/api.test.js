import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { setup } from './setup.js';
import { createApp } from '../src/app.js';
import { runWorker } from '../src/worker.js';

let t, server, base;
before(async () => {
  t = await setup(55443);
  await t.owner.query('UPDATE users SET password_hash = $1', [bcrypt.hashSync('correct-horse', 4)]);
  server = createApp({ db: t.db, jwtSecret: 'x'.repeat(40), loginLimit: 5 }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => { server?.closeAllConnections(); server?.close(); await t?.teardown(); });

async function login(email, password = 'correct-horse') {
  const r = await fetch(`${base}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const cookie = r.headers.get('set-cookie')?.split(';')[0];
  const call = async (method, url, body) => {
    const x = await fetch(base + url, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    return { status: x.status, body: await x.json() };
  };
  return { status: r.status, get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b) };
}
const count = async (sql, a) => (await t.owner.query(sql, a)).rowCount;

test('whole workflow through the API', async () => {
  const [s, w, a, other] = await Promise.all(['s1@x.pk', 'w1@x.pk', 'a@x.pk', 's2@x.pk'].map((e) => login(e)));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]).toString('base64');
  const made = await s.post('/complaints', { categoryId: 1, title: 'Fan is broken', description: 'It does not turn on', location: 'Room 1', photo: png });
  assert.equal(made.status, 201);
  const url = `/complaints/${made.body.id}`;
  assert.equal((await other.get(url)).status, 404);
  assert.equal((await s.post(`${url}/assign`, { staffId: 3 })).status, 403);
  assert.equal((await a.post(`${url}/assign`, { staffId: 3 })).status, 200);
  assert.equal((await w.post(`${url}/start`)).status, 200);
  assert.equal((await w.post(`${url}/note`, { reason: 'Ordered a part' })).status, 200);
  assert.equal((await w.post(`${url}/complete`, { reason: 'Replaced part' })).status, 200);
  assert.equal((await a.post(`${url}/close`, { reason: 'done' })).status, 409);
  assert.equal((await s.post(`${url}/verify`, { result: 'fixed' })).status, 200);
  assert.equal((await a.post(`${url}/close`, { reason: 'Student confirmed' })).status, 200);
  const d = (await s.get(url)).body;
  assert.equal(d.has_photo, true);
  assert.deepEqual(d.history.map((h) => h.action), ['submitted', 'assigned', 'in_progress', 'note', 'work_completed', 'student_fixed', 'closed']);
  const again = await s.post('/complaints', { categoryId: 1, title: 'Fan broke again', description: 'Same problem is back', location: 'Room 1', recurrenceOf: made.body.id });
  assert.equal(again.status, 201);
  assert.equal((await s.get(url)).body.links[0].ref, again.body.ref);
  const report = (await a.get('/admin/report')).body;
  assert.equal(report.totals.confirmed, 1);
  assert.equal((await a.post('/admin/audit/verify')).body.intact, true);
});

test('access control and bad input', async () => {
  const s = await login('s1@x.pk');
  for (const u of ['/admin/report', '/admin/users', '/admin/audit', '/admin/settings']) assert.equal((await s.get(u)).status, 403);
  assert.equal((await fetch(`${base}/complaints`)).status, 401);
  assert.equal((await s.post('/complaints', { categoryId: 1, title: 'x' })).status, 400);
  const good = { categoryId: 1, title: 'Good title', description: 'Long enough text', location: 'Room 2' };
  assert.equal((await s.post('/complaints', { ...good, photo: Buffer.from('<svg onload=alert(1)>').toString('base64') })).status, 400);
  assert.equal((await s.get('/complaints/abc')).status, 400);
});

test('disabling an account ends its session', async () => {
  const [a, s] = await Promise.all([login('a@x.pk'), login('s2@x.pk')]);
  assert.equal((await a.post('/admin/users/2/active', { active: false })).status, 200);
  assert.equal((await s.get('/me')).status, 401);
  assert.equal((await a.post('/admin/users/2/active', { active: true })).status, 200);
});

test('worker: reminder, then no response after the deadline, never resolved', async () => {
  const id = await t.completed();
  await runWorker(t.db);
  assert.equal(await count('SELECT 1 FROM escalations WHERE complaint_id = $1', [id]), 0); // nothing is due yet
  await t.age(id, `verify_due_at = now() + interval '1 hour'`);
  await runWorker(t.db); await runWorker(t.db);
  assert.equal(await count(`SELECT 1 FROM notifications WHERE complaint_id = $1 AND message LIKE 'Reminder%'`, [id]), 1);
  await t.age(id, `verify_due_at = now() - interval '1 minute'`);
  await runWorker(t.db);
  const c = await t.get(id);
  assert.deepEqual([c.admin_status, c.verification], ['work_completed', 'no_response']);
});

test('worker: overdue work goes to the supervisor, then to the admin, without duplicates', async () => {
  const id = await t.submit(); await t.flow.assign(id);
  await t.age(id, `action_due_at = now() - interval '1 hour'`);
  await Promise.all([runWorker(t.db), runWorker(t.db), runWorker(t.db)]);
  assert.equal(await count('SELECT 1 FROM escalations WHERE complaint_id = $1', [id]), 1);
  assert.equal(await count(`SELECT 1 FROM notifications WHERE complaint_id = $1 AND user_id = 6 AND message LIKE '%overdue%'`, [id]), 1);
  await t.age(id, `action_due_at = now() - interval '30 hours'`);
  await runWorker(t.db);
  assert.equal(await count('SELECT 1 FROM escalations WHERE complaint_id = $1 AND level = 2', [id]), 1);
});

test('repeated wrong passwords are blocked', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('a@x.pk', 'wrong')).status, 401);
  assert.equal((await login('a@x.pk', 'wrong')).status, 429);
});
