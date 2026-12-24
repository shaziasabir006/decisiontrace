import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError, notify, adminIds, text, whole, readPhoto } from './helpers.js';
import { runWorker, checkpoint } from './worker.js';

const LIST = `
  SELECT c.id, c.ref, c.title, c.location, c.admin_status, c.verification, c.round, c.created_at, c.updated_at,
         c.action_due_at, c.verify_due_at, c.closed_at, c.assigned_to, c.student_id, c.department_id,
         cat.name AS category, d.name AS department, st.name AS student, sf.name AS staff,
         (SELECT max(level) FROM escalations e WHERE e.complaint_id = c.id AND e.round = c.round
            AND NOT (e.kind = 'student_verification' AND e.level = 1)) AS escalation
    FROM complaints c
    JOIN categories cat ON cat.id = c.category_id
    JOIN departments d ON d.id = c.department_id
    JOIN users st ON st.id = c.student_id
    LEFT JOIN users sf ON sf.id = c.assigned_to`;

export function createApp({ db, jwtSecret, production = false, demoPassword = '', distDir = '', cronSecret = '', loginLimit = 20 }) {
  if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'blob:'], 'style-src': ["'self'", "'unsafe-inline'"],
    'upgrade-insecure-requests': production ? [] : null } } }));
  app.use(cookieParser());
  app.use(express.json({ limit: '3mb' }));
  const cookie = { httpOnly: true, sameSite: 'lax', secure: production, path: '/' };

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // JSON only: other websites cannot send this type with the user's cookie.
    if (req.method !== 'GET' && !req.is('application/json')) throw new HttpError(415, 'Send JSON');
    next();
  });

  api.get('/health', async (req, res) => {
    await db.asSystem((q) => q.query('SELECT 1'));
    res.json({ ok: true });
  });

  // The GitHub timer calls this to run the worker. Without the secret it does not exist.
  const digest = (s) => createHash('sha256').update(s).digest();
  api.post('/cron', async (req, res) => {
    if (!cronSecret || !timingSafeEqual(digest(req.get('authorization') ?? ''), digest(`Bearer ${cronSecret}`))) throw new HttpError(404, 'Not found');
    const done = await runWorker(db);
    res.json({ done, checkpoint: await checkpoint(db) });
  });

  // ------------------------------------------------------------ login
  api.get('/demo', async (req, res) => {
    if (!demoPassword) return res.json({ accounts: [] });
    const { rows } = await db.asSystem((q) => q.query(
      `SELECT u.name, u.email, u.role, d.name AS department, sd.id IS NOT NULL AS supervisor FROM users u
         LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN departments sd ON sd.supervisor_id = u.id
        WHERE u.email LIKE '%@demo.decisiontrace' AND u.active ORDER BY u.id`));
    res.json({ accounts: rows, password: demoPassword });
  });

  const DUMMY = bcrypt.hashSync('not-a-real-password', 10);
  api.post('/login', rateLimit({ windowMs: 15 * 60_000, limit: loginLimit, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many failed attempts. Try again in 15 minutes.' } }), async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const { rows: [u] } = await db.asSystem((q) => q.query('SELECT * FROM users WHERE email = $1', [email]));
    const ok = await bcrypt.compare(String(req.body?.password ?? ''), u?.password_hash ?? DUMMY);
    if (!u || !ok || !u.active) throw new HttpError(401, 'Email or password is wrong');
    res.cookie('dt_session', jwt.sign({ sub: String(u.id) }, jwtSecret, { algorithm: 'HS256', expiresIn: '8h' }), { ...cookie, maxAge: 8 * 3600_000 });
    res.json({ ok: true });
  });
  api.post('/logout', (req, res) => { res.clearCookie('dt_session', cookie); res.json({ ok: true }); });

  // Everything below needs a valid login. The role always comes from the database.
  api.use(async (req, res, next) => {
    let id;
    try { id = Number(jwt.verify(req.cookies.dt_session ?? '', jwtSecret, { algorithms: ['HS256'] }).sub); }
    catch { throw new HttpError(401, 'Please sign in'); }
    const { rows: [u] } = await db.asSystem((q) => q.query(
      `SELECT u.id, u.name, u.email, u.role, u.department_id, d.name AS department, sd.id IS NOT NULL AS supervisor
         FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN departments sd ON sd.supervisor_id = u.id
        WHERE u.id = $1 AND u.active`, [id]));
    if (!u) throw new HttpError(401, 'Please sign in');
    req.user = u;
    next();
  });
  const only = (...roles) => (req, res, next) => {
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'You do not have access to this');
    next();
  };
  const tx = (req, work, reason) => db.asUser(req.user.id, work, reason);
  const find = async (q, id) => {
    const { rows: [c] } = await q.query(`${LIST} WHERE c.id = $1`, [whole(id, 'Complaint')]);
    if (!c) throw new HttpError(404, 'Complaint not found'); // also when it belongs to someone else
    return c;
  };

  api.get('/me', (req, res) => res.json(req.user));
  api.get('/meta', async (req, res) => res.json(await tx(req, async (q) => ({
    categories: (await q.query('SELECT id, name, department_id FROM categories ORDER BY id')).rows,
    departments: (await q.query('SELECT id, name FROM departments ORDER BY id')).rows,
    staff: req.user.role !== 'admin' ? [] : (await q.query(
      `SELECT u.id, u.name, u.department_id,
              (SELECT count(*) FROM complaints c WHERE c.assigned_to = u.id AND c.admin_status <> 'closed') AS open
         FROM users u WHERE u.role = 'staff' AND u.active ORDER BY u.name`)).rows,
  }))));

  // ------------------------------------------------------------ complaints
  api.get('/complaints', async (req, res) => {
    res.json(await tx(req, async (q) => (await q.query(`${LIST} ORDER BY c.updated_at DESC, c.id DESC LIMIT 500`)).rows));
  });

  api.post('/complaints', only('student'), async (req, res) => {
    const b = req.body ?? {};
    const values = [req.user.id, whole(b.categoryId, 'Category'), text(b.title, 'Title', 5, 120),
      text(b.description, 'Description', 10, 2000), text(b.location, 'Location', 2, 120)];
    const photo = readPhoto(b.photo);
    res.status(201).json(await tx(req, async (q) => {
      const { rows: [c] } = await q.query(
        `INSERT INTO complaints (student_id, category_id, title, description, location) VALUES ($1,$2,$3,$4,$5) RETURNING id, ref`, values);
      if (photo) await q.query('INSERT INTO complaint_photos VALUES ($1,$2,$3)', [c.id, photo.mime, photo.data]);
      if (b.recurrenceOf) {
        const old = await find(q, b.recurrenceOf);
        await q.query('INSERT INTO complaint_links (complaint_id, related_id, reason, linked_by) VALUES ($1,$2,$3,$4)',
          [c.id, old.id, `Student reports that ${old.ref} happened again`, req.user.id]);
      }
      await notify(q, await adminIds(q), c.id, `New complaint ${c.ref}: ${values[2]}`);
      return c;
    }));
  });

  api.get('/complaints/:id', async (req, res) => {
    res.json(await tx(req, async (q) => {
      const c = await find(q, req.params.id);
      const { rows: [extra] } = await q.query(
        `SELECT description, EXISTS (SELECT 1 FROM complaint_photos p WHERE p.complaint_id = c.id) AS has_photo FROM complaints c WHERE id = $1`, [c.id]);
      const history = (await q.query(
        `SELECT a.seq, a.action, a.reason, a.actor_role, u.name AS actor, a.old_values, a.new_values, a.created_at, left(a.hash, 12) AS hash,
                (SELECT name FROM users s WHERE s.id = (a.new_values->>'assigned_to')::int) AS assigned_name
           FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.complaint_id = $1 ORDER BY a.seq`, [c.id])).rows;
      const links = (await q.query(
        `SELECT o.id, o.ref, o.title, o.admin_status, o.verification, l.reason FROM complaint_links l
           JOIN complaints o ON o.id = CASE WHEN l.complaint_id = $1 THEN l.related_id ELSE l.complaint_id END
          WHERE $1 IN (l.complaint_id, l.related_id) ORDER BY o.id`, [c.id])).rows;
      return { ...c, ...extra, history, links };
    }));
  });

  api.get('/complaints/:id/photo', async (req, res) => {
    const { rows: [p] } = await tx(req, (q) => q.query('SELECT mime, data FROM complaint_photos WHERE complaint_id = $1', [whole(req.params.id, 'Complaint')]));
    if (!p) throw new HttpError(404, 'No photo');
    res.type(p.mime).send(p.data);
  });

  // Each action only asks for a change. PostgreSQL decides whether the change is allowed.
  const action = (route, role, work) => api.post(`/complaints/:id/${route}`, only(role), async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
    await tx(req, async (q) => work(q, await find(q, req.params.id), req.body ?? {}, reason, req.user), reason);
    res.json({ ok: true });
  });

  action('assign', 'admin', async (q, c, b, reason) => {
    const staffId = whole(b.staffId, 'Staff member');
    await q.query(`UPDATE complaints SET admin_status = 'assigned', assigned_to = $2 WHERE id = $1`, [c.id, staffId]);
    await notify(q, [staffId], c.id, `${c.ref} was assigned to you: ${c.title}`);
    await notify(q, [c.student_id], c.id, `${c.ref} was assigned to the ${c.department} department.`);
  });
  action('start', 'staff', async (q, c) => {
    await q.query(`UPDATE complaints SET admin_status = 'in_progress' WHERE id = $1`, [c.id]);
    await notify(q, [c.student_id], c.id, `Work has started on ${c.ref}.`);
  });
  action('complete', 'staff', async (q, c) => {
    await q.query(`UPDATE complaints SET admin_status = 'work_completed', verification = 'pending' WHERE id = $1`, [c.id]);
    await notify(q, [c.student_id], c.id, `Staff say ${c.ref} is repaired. Is it really fixed?`);
  });
  action('verify', 'student', async (q, c, b) => {
    if (!['fixed', 'partially_fixed', 'not_fixed'].includes(b.result)) throw new HttpError(400, 'Choose fixed, partially fixed or not fixed');
    await q.query(`UPDATE complaints SET verification = $2, admin_status = CASE WHEN $2 = 'fixed' THEN admin_status ELSE 'follow_up' END WHERE id = $1`, [c.id, b.result]);
    await notify(q, [c.assigned_to, ...(await adminIds(q))], c.id, `${c.ref}: the student answered "${b.result.replace('_', ' ')}".`);
  });
  action('close', 'admin', async (q, c) => {
    await q.query(`UPDATE complaints SET admin_status = 'closed' WHERE id = $1`, [c.id]);
    await notify(q, [c.student_id], c.id, `${c.ref} was closed by the administration.`);
  });
  action('link', 'admin', async (q, c, b, reason, user) => {
    const { rows: [o] } = await q.query('SELECT id FROM complaints WHERE ref = $1', [String(b.ref ?? '').trim().toUpperCase()]);
    if (!o) throw new HttpError(404, 'No complaint has that ticket number');
    await q.query('INSERT INTO complaint_links (complaint_id, related_id, reason, linked_by) VALUES ($1,$2,$3,$4)', [c.id, o.id, text(reason, 'Reason', 3, 500), user.id]);
  });
  api.post('/complaints/:id/note', only('staff', 'admin'), async (req, res) => {
    const note = text(req.body?.reason, 'Note', 3, 1000);
    await tx(req, async (q) => { const c = await find(q, req.params.id); await q.query('SELECT add_note($1, $2)', [c.id, note]); });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ notifications
  api.get('/notifications', async (req, res) => res.json(await tx(req, async (q) => (await q.query(
    'SELECT id, complaint_id, message, read_at, created_at FROM notifications ORDER BY id DESC LIMIT 50')).rows)));
  api.post('/notifications/read', async (req, res) => {
    await tx(req, (q) => q.query('UPDATE notifications SET read_at = now() WHERE read_at IS NULL'));
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ admin
  const admin = express.Router();
  api.use('/admin', only('admin'), admin);

  admin.get('/report', async (req, res) => res.json(await tx(req, async (q) => ({
    totals: (await q.query(`
      SELECT count(*) AS total,
        count(*) FILTER (WHERE admin_status IN ('submitted','assigned','in_progress','follow_up')) AS open,
        count(*) FILTER (WHERE admin_status = 'closed') AS closed,
        count(*) FILTER (WHERE verification = 'pending') AS awaiting,
        count(*) FILTER (WHERE verification = 'fixed') AS confirmed,
        count(*) FILTER (WHERE verification = 'no_response') AS no_response,
        count(*) FILTER (WHERE verification IN ('not_fixed','partially_fixed')) AS disputed,
        count(*) FILTER (WHERE admin_status = 'closed' AND verification = 'no_response') AS closed_unconfirmed,
        count(*) FILTER (WHERE action_due_at < now() AND admin_status IN ('submitted','assigned','in_progress','follow_up')) AS overdue
      FROM complaints`)).rows[0],
    departments: (await q.query(`
      WITH first_done AS (
        SELECT complaint_id, min(created_at) AS at FROM audit_log WHERE action = 'work_completed' GROUP BY 1)
      SELECT d.name, count(c.id) AS total,
        count(c.id) FILTER (WHERE c.verification = 'fixed') AS confirmed,
        count(c.id) FILTER (WHERE c.verification = 'no_response') AS no_response,
        count(c.id) FILTER (WHERE c.round > 1) AS came_back,
        (SELECT count(*) FROM escalations e JOIN complaints x ON x.id = e.complaint_id
          WHERE x.department_id = d.id AND e.kind = 'staff_action') AS escalations,
        round((avg(extract(epoch FROM f.at - c.created_at)) / 3600)::numeric, 1)::float AS avg_hours
      FROM departments d LEFT JOIN complaints c ON c.department_id = d.id LEFT JOIN first_done f ON f.complaint_id = c.id
      GROUP BY d.id ORDER BY d.id`)).rows,
  }))));

  admin.get('/escalations', async (req, res) => res.json(await tx(req, async (q) => (await q.query(`
    SELECT e.id, e.kind, e.level, e.round, e.created_at, c.id AS complaint_id, c.ref, c.title, c.admin_status, c.verification,
           d.name AS department, s.name AS supervisor, u.name AS staff
      FROM escalations e JOIN complaints c ON c.id = e.complaint_id JOIN departments d ON d.id = c.department_id
      LEFT JOIN users s ON s.id = d.supervisor_id LEFT JOIN users u ON u.id = c.assigned_to
     WHERE NOT (e.kind = 'student_verification' AND e.level = 1) ORDER BY e.id DESC LIMIT 200`)).rows)));

  admin.get('/audit', async (req, res) => res.json(await tx(req, async (q) => (await q.query(`
    SELECT a.seq, a.action, a.reason, a.actor_role, u.name AS actor, a.created_at, a.complaint_id, c.ref, left(a.hash, 12) AS hash
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN complaints c ON c.id = a.complaint_id
     ORDER BY a.seq DESC LIMIT 100`)).rows)));
  admin.post('/audit/verify', async (req, res) => res.json(await tx(req, async (q) => {
    const { rows: [broken] } = await q.query('SELECT * FROM audit_first_broken()');
    const { rows: [latest] } = await q.query('SELECT * FROM audit_checkpoint()');
    let checkpoint = null;
    if (req.body?.hash) {
      const seq = whole(req.body.seq, 'Checkpoint number');
      const { rows: [a] } = await q.query('SELECT hash FROM audit_log WHERE seq = $1', [seq]);
      checkpoint = { matches: a?.hash === String(req.body.hash).trim() };
    }
    return { intact: !broken, broken: broken ?? null, latest: latest ?? null, checkpoint };
  })));

  admin.get('/users', async (req, res) => res.json(await tx(req, async (q) => (await q.query(`
    SELECT u.id, u.name, u.email, u.role, u.active, d.name AS department FROM users u
      LEFT JOIN departments d ON d.id = u.department_id ORDER BY u.role, u.name`)).rows)));
  admin.post('/users', async (req, res) => {
    const b = req.body ?? {};
    const email = text(b.email, 'Email', 5, 120).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Email is not valid');
    if (!['student', 'staff', 'admin'].includes(b.role)) throw new HttpError(400, 'Role is not valid');
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 72) throw new HttpError(400, 'Password must be 8 to 72 characters');
    const hash = await bcrypt.hash(b.password, 10);
    await tx(req, (q) => q.query('INSERT INTO users (name, email, password_hash, role, department_id) VALUES ($1,$2,$3,$4,$5)',
      [text(b.name, 'Name', 2, 80), email, hash, b.role, b.role === 'staff' ? whole(b.departmentId, 'Department') : null]));
    res.status(201).json({ ok: true });
  });
  admin.post('/users/:id/active', async (req, res) => {
    const id = whole(req.params.id, 'User');
    if (id === req.user.id) throw new HttpError(400, 'You cannot disable your own account');
    await tx(req, async (q) => {
      const { rows: [u] } = await q.query('SELECT email FROM users WHERE id = $1', [id]);
      if (!u) throw new HttpError(404, 'User not found');
      if (demoPassword && u.email.endsWith('@demo.decisiontrace')) throw new HttpError(400, 'Demo accounts cannot be disabled');
      await q.query('UPDATE users SET active = $2 WHERE id = $1', [id, req.body?.active === true]);
    });
    res.json({ ok: true });
  });

  admin.get('/settings', async (req, res) => res.json(await tx(req, async (q) => (await q.query('SELECT verify_minutes, escalate_minutes FROM settings')).rows[0])));
  admin.post('/settings', async (req, res) => {
    const v = whole(req.body?.verifyMinutes, 'Confirmation time', 2, 43200);
    const e = whole(req.body?.escalateMinutes, 'Escalation time', 1, 43200);
    await tx(req, (q) => q.query('UPDATE settings SET verify_minutes = $1, escalate_minutes = $2 WHERE id = 1', [v, e]));
    res.json({ ok: true });
  });

  api.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // ------------------------------------------------------------ website files
  if (distDir && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir));
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(distDir, 'index.html')) : next()));
  }

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const known = {
      DT001: [409, err.message],
      23514: [409, 'That combination of statuses or values is not allowed'],
      23505: [409, 'That already exists'],
      23503: [400, 'A selected item does not exist'],
      42501: [403, 'You do not have access to this'],
    }[err.code];
    const [status, message] = known ?? [err.status ?? 500, err.status && err.status < 500 ? err.message : 'Something went wrong'];
    if (status >= 500) console.error(err);
    res.status(status).json({ error: message });
  });
  return app;
}
