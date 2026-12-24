// Creates the tables and the limited "dt_app" account. Uses the OWNER connection.
import fs from 'node:fs';
import pg from 'pg';
import { pathToFileURL } from 'node:url';

export async function migrate(ownerUrl, appPassword) {
  if (!ownerUrl || !appPassword) throw new Error('Set OWNER_DATABASE_URL and APP_DB_PASSWORD first');
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const { rows: [t] } = await client.query(`SELECT to_regclass('public.complaints') AS found`);
    if (!t.found) {
      // Never touch a database that already belongs to another project.
      const { rows } = await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' LIMIT 5`);
      if (rows.length) throw new Error(`This database already has other tables (${rows.map((r) => r.tablename).join(', ')}). Use a new, empty database.`);
    }
    const pw = client.escapeLiteral(appPassword);
    const { rowCount } = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = 'dt_app'`);
    await client.query(rowCount
      ? `ALTER ROLE dt_app LOGIN PASSWORD ${pw}`
      : `CREATE ROLE dt_app LOGIN PASSWORD ${pw}`);
    if (t.found) return 'already up to date';
    await client.query('BEGIN');
    await client.query(fs.readFileSync(new URL('../db/001_schema.sql', import.meta.url), 'utf8'));
    await client.query('COMMIT');
    return 'schema created';
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

export function appUrl(ownerUrl, appPassword) {
  const u = new URL(ownerUrl);
  u.username = 'dt_app';
  u.password = appPassword;
  return u.toString();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log('Migration:', await migrate(process.env.OWNER_DATABASE_URL, process.env.APP_DB_PASSWORD));
}
