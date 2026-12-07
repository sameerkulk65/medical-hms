# Moving from PostgreSQL (Neon) to SQLite

Branch: `feature/sqlite-migration`. The PostgreSQL version stays available on `chore/phase2-security-fixes`. The Neon database was never modified.

**Status: done.** The database was created on 2026-11-30 at `C:\ProgramData\MedicareHMS\dev.db` with both migrations, and seeded with the system data only: 9 roles, 74 permissions, 294 role-permission assignments and the 11 departments. There are no patients, no staff and no demo records. The first administrator is created with `bootstrap-admin.js` (see below). The installed Prisma client is the SQLite one.

## Decisions

| Question | Decision |
|---|---|
| Where is the database? | `C:\ProgramData\MedicareHMS\dev.db`, outside OneDrive |
| Existing Neon data | Start with a completely fresh database; no demo or dummy records; Neon is kept untouched as a backup |
| Departments | The 11 standard departments are system data and are included with the system seed |
| Money columns | Kept as `Decimal` (stored as floating point by SQLite), with tests for rounding, billing, payments and insurance |
| Nurse ward rule | Kept as in PostgreSQL: one open (no end date) ward assignment per nurse. The application now says so clearly instead of failing |

## What changed

**Schema and migrations** (`backend/prisma/`)
- `schema.prisma`: SQLite; native-type attributes removed; the two list columns (`availableShifts`, `flags`) became `Json?`.
- `migrations/20261130120000_sqlite_baseline`: 79 tables, 144 indexes, and the 24 CHECK rules written inside the table definitions.
- `migrations/20261130120100_sqlite_integrity`: 6 partial unique indexes and 29 triggers (the 23 PostgreSQL triggers; SQLite needs one trigger per event).
- `postgres/`: the PostgreSQL schema, its six migrations, the old SQL check files and `run-checks.js`, kept for rollback (moved with `git mv`, nothing deleted).

**Application** (`backend/src/`)
- `config/sqlite.js`, `database.js`, `database.settings.js`, `integrity.js`, `dateOnly.js`, `env.js`, `server.js`: the SQLite address, one connection, WAL / foreign keys / recursive triggers / busy timeout, start-up checks, and the date-only guard.
- 52 case-insensitive searches simplified (SQLite's `contains` ignores case for ordinary letters); 9 row locks replaced by `utils/locks.js`; `skipDuplicates` replaced in the seeds; seed and deployment scripts adapted.
- `middleware/error.middleware.js`: clear, safe answers for SQLite refusals.
- Nurse ward assignments respect the one-open-ward rule (`staff.wardAssignments.js`, Staff page).

**Tools**: `npm run db:check` (read-only health check), `npm run db:backup` (safe online backup).

## Behaviour you should know about

- **Start-up is strict.** The server refuses to start if the file is missing or empty (it never creates one), if a migration is pending, or if any of the 59 protections is missing.
- **PostgreSQL addresses are refused** in `DATABASE_URL`, with a message that does not echo the address.
- **Triggers and Prisma.** Prisma reports a trigger refusal made through its normal API as `P2003` ("foreign key"). The error handler words that answer to cover both cases ("related record in use, or this record is protected and cannot be deleted").
- **Connection settings** live per connection in SQLite. The server applies them at start-up and checks them every minute. `recursive_triggers` must stay ON: without it `INSERT OR REPLACE` would bypass delete protection. A test fails if application code ever uses `INSERT OR REPLACE`.
- **Date-only columns.** The 21 PostgreSQL `DATE` columns are timestamps now; every write is cut to midnight UTC so comparisons by date keep working.
- **Search** ignores case only for plain letters (A to Z); accented letters are case-sensitive.
- **Sort order** of text is by character code (capital letters first) instead of PostgreSQL's dictionary order.
- **Money**: Prisma passes amounts to SQLite at 15 significant digits, so `0.1 + 0.2` is stored as exactly `0.3`. All amounts are whole paise in practice; the CHECK rules and the tests keep it that way.
- **One writer.** SQLite allows one writer at a time. The application uses one connection, so its own requests run one after another; the write locks protect against other programs using the file.

## How it is tested

| Suite | What it proves |
|---|---|
| `sqlite-integrity` (79 tests) | The migrations apply to an empty database and match `schema.prisma`; every CHECK, partial index, trigger and foreign key behaves as in PostgreSQL, tested with real SQL and real Prisma calls. A run against deliberately sabotaged migrations fails, so the tests do notice a missing rule |
| `sqlite-app` (22 tests) | The real application on a real file: sign-in, lockout, refresh and reuse detection, sessions, audit, patients and search, appointments and double-booking, billing money and concurrent payments, insurance, admissions with concurrent beds, the nurse ward scope, staff accounts, documents, date-only handling, backup |
| `sqlite-config` (16 tests) | Addresses, paths, start-up checks, locks, error answers, and guards that fail if PostgreSQL-only code returns |
| `sqlite-cli` (5 tests) | The real `db:check` and `db:backup` programs run as separate processes against a temporary database (they need the SQLite Prisma client installed) |
| All other suites | Routes, permissions and rules against a fake database, unchanged in meaning |

Run everything: `npm test` from the project root.

## What the final step did (2026-11-30)

1. Stop the servers (`npm run stop`).
2. Create the folder `C:\ProgramData\MedicareHMS` and restrict it to the account that runs the server.
3. Put the new address in `backend/.env`, keeping the Neon values in `backend/.env.neon`:
   `DATABASE_URL="file:C:/ProgramData/MedicareHMS/dev.db"` (and remove `DIRECT_URL`).
4. From `backend/`: `npx prisma generate` (switches the installed client from PostgreSQL to SQLite), then `npm run prisma:deploy` (creates the file with both migrations).
5. System data, run by hand: `npm run seed:system` (roles, permissions), `node prisma/seed/departments-seed.js` (the 11 departments), then `node prisma/seed/bootstrap-admin.js` (the first Super Admin, with a hidden password prompt). No demo data.
6. `npm run db:check`, then `npm start`, sign in, and take a first backup with `npm run db:backup`.

The folder `C:\ProgramData\MedicareHMS` is restricted to the owner account, SYSTEM and Administrators. The first backup was taken with `npm run db:backup` into its `backups` subfolder and verified. A first real backup run found a mistake the tests had missed (the script made the connection read-only, which SQLite does not allow for `VACUUM INTO`); it was fixed and `sqlite-cli.test.js` now runs the real command-line tools against a temporary database.

To go back to PostgreSQL: check out `chore/phase2-security-fixes`, restore `.env` from `.env.neon`, and run `npx prisma generate` with no server running.

## Known limits

- Enum values (statuses and types) are no longer limited by the database itself; Prisma validates them in the application. A raw SQL write could store an invalid status.
- Ids are text; SQLite does not check that they are UUIDs.
- A future migration that changes a column of a protected table must re-create that table's CHECKs, triggers and indexes (SQLite rebuilds the table). `sqlite-integrity` and the start-up check catch a missing rule.
- Tested on the real database: the server starts, all 13 modules are mounted, the deep health check passes. Not tested: signing in and using the screens against the real file (needs the administrator account), load, and long-running behaviour.
