import pg from 'pg';

pg.types.setTypeParser(20, Number); // bigint counts and audit sequence numbers

export function createDb(connectionString, { max = 8, onPool } = {}) {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 15000 });
  pool.on('error', (e) => console.error('Idle database connection lost:', e.message));

  onPool?.(pool);

  // Every request runs in one transaction that carries the identity of the person acting.
  // The database triggers and row level security read these values.
  async function run({ actorId = null, system = false, reason = '' }, work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.actor_id', $1, true), set_config('app.is_system', $2, true), set_config('app.reason', $3, true)`,
        [actorId ? String(actorId) : '', system ? 'yes' : '', reason ?? '']);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  return {
    asUser: (actorId, work, reason) => run({ actorId, reason }, work),
    asSystem: (work) => run({ system: true }, work),
    close: () => pool.end(),
  };
}
