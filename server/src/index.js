import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from './db.js';
import { createApp } from './app.js';
import { startWorker } from './worker.js';

const { DATABASE_URL, JWT_SECRET, DEMO_PASSWORD, PORT = 3000, NODE_ENV } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is missing');
const db = createDb(DATABASE_URL);
const app = createApp({
  db, jwtSecret: JWT_SECRET, demoPassword: DEMO_PASSWORD, production: NODE_ENV === 'production',
  distDir: path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist'),
});
app.listen(PORT, () => console.log(`DecisionTrace is running on port ${PORT}`));
startWorker(db);
