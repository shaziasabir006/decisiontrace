# DecisionTrace

A campus complaint system for Qarshi University. Staff record what they did; the student decides whether the problem was really fixed.
Team: Shazia, Sehar and Farhan (BSCS, 5th semester, Web Technologies).

**Built with:** React, Node.js/Express, PostgreSQL.

## Run it on your computer
You need Node.js 22 or newer. A local PostgreSQL server is included.

    npm install
    npm run build
    npm run dev

Open http://localhost:3000 and choose a demo account. Run the tests with `npm test`.

## Folders
| Path | What it does |
|---|---|
| `server/db/001_schema.sql` | Tables, status rules, audit log, access rights |
| `server/src/app.js` | Login and API |
| `server/src/worker.js` | Reminders and escalations |
| `server/src/serverless.js`, `api/` | Online (Vercel) version of the server |
| `.github/workflows/worker.yml` | Timer that runs the worker online |
| `server/test/` | 27 automated tests |
| `client/src/` | React screens |

## Put it online (Vercel, Neon and GitHub)
1. Create a PostgreSQL database on Neon and copy its connection string into `.env` (see `.env.example`).
2. Run `npm run setup:online`. It creates the tables, sample data and an `online.env` file.
3. Push the code to GitHub. `.env` and `online.env` are ignored and must never be uploaded.
4. Import the repository in Vercel and paste in the values from `online.env`.
5. In the GitHub repository settings, under Actions, add the variable `SITE_URL` (the website address, no slash at the end) and the secret `CRON_SECRET` (from `online.env`).

A normal visit runs the worker, at most about once a minute. With no visitors, the GitHub timer runs it. The timer is set to every 5 minutes, but on the first night GitHub started it only twice in about 14 hours, so expect gaps of hours.
