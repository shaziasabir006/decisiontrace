// Run once on your own computer: prepares the online database and writes the settings for the host.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { appUrl, migrate } from './src/migrate.js';
import { seed } from './src/seed.js';

const owner = process.env.OWNER_DATABASE_URL;
if (!owner) throw new Error('Put OWNER_DATABASE_URL in the .env file first');
if (fs.existsSync('online.env')) throw new Error('online.env already exists. Setup was done before; running it again would change the database password.');
const secret = (n) => randomBytes(n).toString('base64url');
const appPassword = `Dt1-${secret(24)}`;
const demoPassword = `demo-${secret(6)}`;
console.log('Migration:', await migrate(owner, appPassword));
fs.writeFileSync('online.env', `DATABASE_URL=${appUrl(owner, appPassword)}\nJWT_SECRET=${secret(48)}\nDEMO_PASSWORD=${demoPassword}\nCRON_SECRET=${secret(32)}\nNODE_ENV=production\n`);
console.log('Seed:', await seed(owner, appPassword, demoPassword));
console.log('Done. Paste the contents of online.env into the Environment page of your host.');
