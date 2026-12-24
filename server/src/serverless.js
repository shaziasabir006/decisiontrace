// Vercel version of index.js. There is no server that is always on, so the worker is started by
// the GitHub timer (.github/workflows/worker.yml), and also by normal visits, at most once a minute.
import { attachDatabasePool, waitUntil } from '@vercel/functions';
import { createDb } from './db.js';
import { createApp } from './app.js';
import { runWorker } from './worker.js';

const { DATABASE_URL, JWT_SECRET, DEMO_PASSWORD, CRON_SECRET, NODE_ENV } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is missing');
export const db = createDb(DATABASE_URL, { max: 3, onPool: attachDatabasePool });
const app = createApp({ db, jwtSecret: JWT_SECRET, demoPassword: DEMO_PASSWORD, cronSecret: CRON_SECRET, production: NODE_ENV === 'production' });

let lastRun = 0;
export default function handler(req, res) {
  if (Date.now() - lastRun > 60_000 && !req.url.startsWith('/api/cron')) {
    lastRun = Date.now();
    // Runs beside the visitor's request, so the page does not wait for it.
    waitUntil(runWorker(db).catch((e) => console.error('Worker failed, will retry:', e.message)));
  }
  return app(req, res);
}
