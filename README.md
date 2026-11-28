# Medicare HMS V2

Hospital management system: Node.js/Express + Prisma + PostgreSQL (Neon) backend, React 19 + Vite frontend.

> **Status: partial, in active development. Not suitable for real patient data.**
> Last status review: 2026-11-28 (Phase 0 audit). See `docs/REVIEW_AND_STATUS.md` for the full findings.

## What works today

Backend (`backend/src`, registered in `server.js`):

| Module | Routes | Notes |
|---|---|---|
| Auth | `/api/auth` login, refresh, logout, me, change-password | JWT access token + rotating refresh cookie, bcrypt, lockout, forced first-login password change |
| Patients | `/api/patients` list, get, create, update, archive | Archive only, no hard delete |
| Staff | `/api/staff` list, create, departments | Creates doctor/nurse records only; does **not** create a login account |
| Appointments | `/api/appointments` list, get, book, edit, cancel, reschedule, status, doctors | No frontend screen yet |
| Dashboard | `/api/dashboard` | Counts and recent patients |

Frontend (`frontend/frontend`): login, mandatory password change, dashboard, patients, staff. There is no appointments screen.

Database: 72-table PostgreSQL schema (`backend/prisma/schema.prisma`), 9 roles / 74 permissions (`permissions.matrix.json`), and SQL safety rules (`docs/manual-constraints.sql`, embedded in the second migration).

## Not built yet

Admissions and beds, pharmacy, laboratory, billing and insurance, emergency and ambulance, HR (attendance, leave), notifications, document upload, CI.

## Known issues (headline items)

1. (Resolved in Phase 1) `schema.prisma` now includes the document-storage changes from migration `20261125090000_document_storage_security`. `schema-backup.prisma` is a stale design copy and should not be used. Whether the migrations are applied to Neon is still unverified.
2. New staff cannot log in (no account-creation endpoint).
3. (Mostly resolved in Phase 2) Permission scopes, appointment race conditions, audit logging and the hardcoded URLs. Remaining items, including the database-level overlap rule that needs a migration, are listed in `docs/REVIEW_AND_STATUS.md`.
4. Sessions are lost on page reload; there is no appointments screen.

## Configuration (backend/.env, never committed)

Required: `DATABASE_URL`, `JWT_ACCESS_SECRET` (long random value). Also used: `DIRECT_URL` (migrations), `PORT`. Optional: `CORS_ORIGINS` (comma-separated origins; a built-in development list is used if unset), `TRUST_PROXY` (number of reverse-proxy hops), `HOSPITAL_TIMEZONE` (default `Asia/Kolkata`). Frontend: `VITE_API_URL`.

## Checks

From `backend/`: `npm run check` (syntax) and `npm test` (uses a fake database; never touches `.env` or Neon).

## Folder guide

- `backend/` Express API, Prisma schema, migrations, seeds, read-only SQL checks.
- `frontend/frontend/` the React/Vite app that is actually used. `frontend/` itself also holds an unused TypeScript Vite starter.
- `docs/` database design, permissions, folder structure, manual SQL constraints, status review.
- `legacy-v1/` the original MongoDB application, preserved unchanged and not connected to v2.
- `START-MEDICARE.ps1` launcher (installs missing dependencies, generates the Prisma client, runs a read-only `migrate status`, starts both servers).

## Safety rules

1. Secrets live only in `backend/.env`, which is git-ignored. Never commit, share or paste it. `backend/.env.example` holds placeholders only.
2. Never run `prisma migrate dev`, `migrate reset` or `db push` against the Neon database. Apply migrations only with `npx prisma migrate deploy`, after review and a backup.
3. Records are archived or status-changed, never deleted. Database triggers enforce this on key tables.
4. Keep the original MongoDB database and the v1 ZIP as separate backups.
5. Complete security, privacy, compliance, backup and clinical review before any real patient data is used.

## Source control

Git was initialised on 2026-11-28 with a baseline commit of the code exactly as received. Work happens on branches; `main` holds the baseline. A file backup (without `.env` or `node_modules`) was also taken before any changes.

## Original v1 provenance

The files under `legacy-v1/` were extracted from the supplied `medicare-hms.zip` (SHA-256 `e4551ff6f5cc5f87f8d0db125f97c0eaefb1fac1862be5e613f851845fa8af86`).
