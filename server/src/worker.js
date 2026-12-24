// Background worker: finds overdue complaints on a timer. No open browser or page refresh is needed.
import { notify, adminIds } from './helpers.js';

const OVERDUE_ACTION = `c.admin_status IN ('submitted','assigned','in_progress','follow_up') AND c.action_due_at < now()`;
const UNCONFIRMED = `c.verification = 'pending'`;

export async function runWorker(db) {
  const done = { escalated: 0, reminders: 0, noResponse: 0 };
  const jobs = await db.asSystem(async (q) => (await q.query(`
    SELECT c.id, 'action' AS job FROM complaints c WHERE ${OVERDUE_ACTION}
    UNION ALL
    SELECT c.id, 'verify' FROM complaints c, settings s WHERE ${UNCONFIRMED}
       AND c.verify_due_at - make_interval(mins => s.verify_minutes / 2) < now()`)).rows);

  for (const { id, job } of jobs) {
    try {
      // One transaction per complaint. The row is locked and its state is checked again,
      // because a student or staff member may have acted a moment ago.
      await db.asSystem((q) => (job === 'action' ? overdueAction(q, id, done) : unconfirmed(q, id, done)));
    } catch (e) {
      console.error(`Worker could not process complaint ${id}:`, e.message); // tried again next time
    }
  }
  return done;
}

// Returns true only the first time; the UNIQUE constraint blocks duplicates.
async function escalate(q, c, kind, level) {
  const { rowCount } = await q.query(
    `INSERT INTO escalations (complaint_id, round, kind, level) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [c.id, c.round, kind, level]);
  return rowCount === 1;
}

async function overdueAction(q, id, done) {
  const { rows: [c] } = await q.query(`
    SELECT c.*, c.action_due_at + make_interval(mins => s.escalate_minutes) < now() AS very_late
      FROM complaints c, settings s WHERE c.id = $1 AND ${OVERDUE_ACTION} FOR UPDATE OF c SKIP LOCKED`, [id]);
  if (!c) return;
  const { rows: [d] } = await q.query('SELECT supervisor_id FROM departments WHERE id = $1', [c.department_id]);
  if (await escalate(q, c, 'staff_action', 1)) {
    done.escalated++;
    await notify(q, [d.supervisor_id, c.assigned_to], id, `${c.ref} is overdue: no completed work before the deadline.`);
    if (!c.assigned_to) await notify(q, await adminIds(q), id, `${c.ref} is overdue and has not been assigned.`);
  }
  if (c.very_late && await escalate(q, c, 'staff_action', 2)) {
    done.escalated++;
    await notify(q, await adminIds(q), id, `${c.ref} is still overdue after the supervisor was alerted.`);
  }
}

async function unconfirmed(q, id, done) {
  const { rows: [c] } = await q.query(`
    SELECT c.*, c.verify_due_at < now() AS expired FROM complaints c
     WHERE c.id = $1 AND ${UNCONFIRMED} FOR UPDATE OF c SKIP LOCKED`, [id]);
  if (!c) return;
  if (!c.expired) {
    if (await escalate(q, c, 'student_verification', 1)) {
      done.reminders++;
      await notify(q, [c.student_id], id, `Reminder: please confirm whether ${c.ref} is really fixed.`);
    }
    return;
  }
  // No answer in time. This is recorded as "no response" and is never counted as resolved.
  await q.query(`UPDATE complaints SET verification = 'no_response' WHERE id = $1`, [id]);
  if (await escalate(q, c, 'student_verification', 2)) {
    done.noResponse++;
    await notify(q, await adminIds(q), id, `${c.ref}: the student did not confirm the repair in time.`);
    await notify(q, [c.student_id], id, `You did not confirm ${c.ref} in time. You can still tell us if it is not fixed.`);
  }
}

// The latest entry number and hash. Saved outside the database, it can expose later tampering.
export const checkpoint = (db) =>
  db.asSystem(async (q) => (await q.query('SELECT * FROM audit_checkpoint()')).rows[0] ?? null);

export function startWorker(db, everyMs = 60_000) {
  let busy = false;
  let lastCheckpoint = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await runWorker(db);
      if (r.escalated || r.reminders || r.noResponse) console.log('Worker:', JSON.stringify(r));
      // The hosting log is outside the database, so it can expose later tampering.
      if (Date.now() - lastCheckpoint > 3_600_000) {
        lastCheckpoint = Date.now();
        const cp = await checkpoint(db);
        if (cp) console.log(`AUDIT CHECKPOINT seq=${cp.seq} hash=${cp.hash}`);
      }
    } catch (e) {
      console.error('Worker failed, will retry:', e.message);
    } finally {
      busy = false;
    }
  };
  tick(); // catches up on anything missed while the server was off
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
}
