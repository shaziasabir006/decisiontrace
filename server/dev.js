// "npm run dev": starts a local database, adds sample data and runs the server on port 3000.
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { startLocalPg } from './local-pg.js';
import { migrate, appUrl } from './src/migrate.js';
import { seed } from './src/seed.js';

const appPassword = 'local-app';
process.env.DEMO_PASSWORD ||= 'demo-campus-2026';
const local = await startLocalPg({ dir: path.join(os.homedir(), '.decisiontrace', 'data'), port: 55432 });
console.log('Migration:', await migrate(local.url, appPassword));
console.log('Seed:', await seed(local.url, appPassword, process.env.DEMO_PASSWORD));
process.env.DATABASE_URL = appUrl(local.url, appPassword);
process.env.JWT_SECRET ||= randomBytes(32).toString('hex');
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await local.stop(); process.exit(0); });
await import('./src/index.js');
