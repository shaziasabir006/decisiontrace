// Fills an empty database with sample departments, demo accounts and complaints.
// The complaints go through the same rules as real ones, so their history is genuine.
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { createDb } from './db.js';
import { appUrl } from './migrate.js';

export async function seed(ownerUrl, appPassword, demoPassword) {
  if (!demoPassword || demoPassword.length < 8) throw new Error('Set DEMO_PASSWORD (8 or more characters)');
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  const db = createDb(appUrl(ownerUrl, appPassword));
  try {
    if ((await owner.query('SELECT 1 FROM users LIMIT 1')).rowCount) return 'database already has data';
    const hash = await bcrypt.hash(demoPassword, 10);
    const one = async (sql, args) => (await owner.query(sql, args)).rows[0].id;
    const dept = {};
    for (const n of ['Maintenance', 'IT Facilities', 'Security']) dept[n] = await one('INSERT INTO departments (name) VALUES ($1) RETURNING id', [n]);
    const user = (name, key, role, d) => one(
      'INSERT INTO users (name, email, password_hash, role, department_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [name, `${key}@demo.decisiontrace`, hash, role, d ? dept[d] : null]);
    const student = await user('Demo Student', 'student', 'student');
    const student2 = await user('Second Student', 'student2', 'student');
    const staff = await user('Maintenance Staff', 'staff', 'staff', 'Maintenance');
    const sup = await user('Maintenance Supervisor', 'supervisor', 'staff', 'Maintenance');
    const it = await user('IT Staff', 'it', 'staff', 'IT Facilities');
    const guard = await user('Security Staff', 'security', 'staff', 'Security');
    const admin = await user('Demo Admin', 'admin', 'admin');
    for (const [d, s] of [['Maintenance', sup], ['IT Facilities', it], ['Security', guard]]) {
      await owner.query('UPDATE departments SET supervisor_id = $2 WHERE id = $1', [dept[d], s]);
    }
    const cat = {};
    for (const [n, d, h] of [['Electrical', 'Maintenance', 48], ['Plumbing and water', 'Maintenance', 48], ['Furniture', 'Maintenance', 96],
      ['Computers and labs', 'IT Facilities', 48], ['Internet and Wi-Fi', 'IT Facilities', 24], ['Safety and lighting', 'Security', 24]]) {
      cat[n] = await one('INSERT INTO categories (name, department_id, action_hours) VALUES ($1,$2,$3) RETURNING id', [n, dept[d], h]);
    }

    const set = (who, id, sql, reason) => db.asUser(who, (q) => q.query(`UPDATE complaints SET ${sql} WHERE id = ${id}`), reason);
    const submit = (who, c, title, location, description) => db.asUser(who, async (q) => (await q.query(
      `INSERT INTO complaints (student_id, category_id, title, location, description) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [who, cat[c], title, location, description])).rows[0].id);
    const assign = (id, who) => set(admin, id, `admin_status='assigned', assigned_to=${who}`);
    const start = (id, who) => set(who, id, `admin_status='in_progress'`);
    const complete = (id, who, why) => set(who, id, `admin_status='work_completed', verification='pending'`, why);

    let id = await submit(student, 'Electrical', 'Broken classroom fan', 'Block A, Room 12', 'The ceiling fan near the window does not turn on at all.');
    await assign(id, staff); await start(id, staff); await complete(id, staff, 'Replaced the capacitor and tested the fan.');

    id = await submit(student, 'Plumbing and water', 'Library water cooler not cooling', 'Library, ground floor', 'The water cooler gives warm water since Monday morning.');
    await assign(id, staff); await start(id, staff);

    const chair = id = await submit(student, 'Furniture', 'Damaged classroom chair', 'Block B, Room 4', 'One chair in the second row has a broken leg and is unsafe.');
    await assign(id, staff); await start(id, staff); await complete(id, staff, 'Chair repaired in the workshop.');
    await set(student, id, `verification='fixed'`); await set(admin, id, `admin_status='closed'`, 'Student confirmed the repair.');

    id = await submit(student2, 'Computers and labs', 'Lab computers will not start', 'Computer Lab 2', 'Three computers in the last row show a black screen.');
    await assign(id, it); await start(id, it); await complete(id, it, 'Power supplies replaced in all three computers.');
    await set(student2, id, `verification='partially_fixed', admin_status='follow_up'`, 'Two work now, but computer 14 still does not start.');

    await submit(student, 'Internet and Wi-Fi', 'Wi-Fi drops in seminar hall', 'Seminar Hall', 'The connection drops every few minutes during lectures.');

    const chair2 = await submit(student2, 'Furniture', 'Another broken chair in same room', 'Block B, Room 4', 'A different chair in Room 4 has a cracked seat.');
    await db.asUser(admin, (q) => q.query('INSERT INTO complaint_links (complaint_id, related_id, reason, linked_by) VALUES ($1,$2,$3,$4)',
      [chair2, chair, 'Same room and same type of furniture', admin]));

    const late = await submit(student2, 'Safety and lighting', 'Parking area light is off', 'Main parking', 'The light beside the gate is off, so the area is dark at night.');
    await assign(late, guard);
    // Sample data only: move this deadline into the past so the worker has something to escalate.
    await owner.query('BEGIN');
    await owner.query('ALTER TABLE complaints DISABLE TRIGGER USER');
    await owner.query(`UPDATE complaints SET action_due_at = now() - interval '1 hour' WHERE id = $1`, [late]);
    await owner.query('ALTER TABLE complaints ENABLE TRIGGER USER');
    await owner.query('COMMIT');
    return 'sample data added';
  } finally {
    await db.close();
    await owner.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log('Seed:', await seed(process.env.OWNER_DATABASE_URL, process.env.APP_DB_PASSWORD, process.env.DEMO_PASSWORD));
}
