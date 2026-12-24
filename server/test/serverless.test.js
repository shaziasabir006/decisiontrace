import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setup } from './setup.js';

let t, server, base, live;
const secret = 'timer-secret-for-tests';
before(async () => {
  t = await setup(55446);
  Object.assign(process.env, { DATABASE_URL: t.url, JWT_SECRET: 'x'.repeat(40), CRON_SECRET: secret, DEMO_PASSWORD: '' });
  live = await import('../../api/index.js').then(async (m) => ({ handler: m.default, db: (await import('../src/serverless.js')).db }));
  server = http.createServer(live.handler).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await live?.db.close(); await t?.teardown(); });

const cron = (auth) => fetch(`${base}/api/cron`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...(auth && { authorization: auth }) } });
const escalations = async (id) => (await t.owner.query('SELECT count(*)::int AS n FROM escalations WHERE complaint_id = $1', [id])).rows[0].n;

test('timer link needs the secret, escalates once and returns a checkpoint', async () => {
  const id = await t.submit();
  await t.age(id, `action_due_at = now() - interval '1 minute'`);
  assert.equal((await cron()).status, 404);
  assert.equal((await cron('Bearer wrong')).status, 404);
  assert.equal(await escalations(id), 0);
  const r = await cron(`Bearer ${secret}`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.done.escalated, 1);
  assert.match(body.checkpoint.hash, /^[0-9a-f]{64}$/);
  await cron(`Bearer ${secret}`);
  assert.equal(await escalations(id), 1);
});

test('a normal visit also starts the worker', async () => {
  const id = await t.submit();
  await t.age(id, `action_due_at = now() - interval '1 minute'`);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  for (let i = 0; i < 40 && !(await escalations(id)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await escalations(id), 1);
});
