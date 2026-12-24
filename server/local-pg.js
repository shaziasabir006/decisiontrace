// A real PostgreSQL server for development and tests, so nothing has to be installed.
// The program files come from the "embedded-postgres" npm package.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const exe = process.platform === 'win32' ? '.exe' : '';

function programFiles() {
  const require = createRequire(import.meta.url);
  const plat = process.platform === 'win32' ? 'windows' : process.platform;
  const entry = require.resolve(`@embedded-postgres/${plat}-${process.arch}`);
  let native = path.join(entry.slice(0, entry.lastIndexOf(`${plat}-${process.arch}`)), `${plat}-${process.arch}`, 'native');
  // Windows cannot start programs from very long paths, so use a short copy in that case.
  if (process.platform === 'win32' && native.length > 120) {
    const short = path.join(os.tmpdir(), 'dt-pg17');
    if (!fs.existsSync(path.join(short, 'ready'))) {
      fs.cpSync(native, short, { recursive: true });
      fs.writeFileSync(path.join(short, 'ready'), '');
    }
    native = short;
  }
  return path.join(native, 'bin');
}

export async function startLocalPg({ dir, port, password = 'local-owner' }) {
  const bin = programFiles();
  const fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));
  if (fresh) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const pwFile = `${dir}.pw`;
    fs.writeFileSync(pwFile, password);
    execFileSync(path.join(bin, `initdb${exe}`),
      ['-D', dir, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${pwFile}`, '-E', 'UTF8', '--locale=C', '--no-sync'], { stdio: 'pipe' });
    fs.rmSync(pwFile);
  }
  const child = spawn(path.join(bin, `postgres${exe}`), ['-D', dir, '-p', String(port), '-h', '127.0.0.1'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  child.stderr.on('data', (d) => { log = (log + d).slice(-4000); });
  const base = `postgres://postgres:${password}@127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const c = new pg.Client({ connectionString: `${base}/postgres` });
    c.on('error', () => {});
    try {
      await c.connect();
      const { rowCount } = await c.query(`SELECT 1 FROM pg_database WHERE datname = 'decisiontrace'`);
      if (!rowCount) await c.query('CREATE DATABASE decisiontrace');
      await c.end();
      break;
    } catch (e) {
      await c.end().catch(() => {});
      if (i > 60 || child.exitCode !== null) { child.kill(); throw new Error(`PostgreSQL did not start: ${e.message}\n${log}`); }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    try { execFileSync(path.join(bin, `pg_ctl${exe}`), ['stop', '-D', dir, '-m', 'fast', '-w'], { stdio: 'ignore' }); } catch { child.kill(); }
  });
  return { url: `${base}/decisiontrace`, stop };
}
