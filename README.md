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
| `server/test/` | 25 automated tests |
| `client/src/` | React screens |

## Put it online
1. Create an online PostgreSQL database and copy its connection string into `.env` (see `.env.example`).
2. Run `npm run setup:online`. It creates the tables, sample data and a `render.env` file.
3. Push the code to GitHub. `.env` and `render.env` are ignored and must never be uploaded.
4. Create a web service from the repository (`render.yaml` has the commands) and paste in the values from `render.env`.
