# Medicare HMS V2: review and status

Review date: 2026-11-28 (Phase 0). Method: read-only inspection of source, schema, migrations and SQL files. No database was contacted and `.env` was not read. Findings below come from the files, not from a running system, so anything about runtime behaviour or the live Neon database is unverified.

## Summary

The earlier version of this file said the v2 application was "not built yet". That is no longer true. A working backend and frontend exist for authentication, patients, staff, appointments (API only) and a dashboard. Most hospital domains in the 72-table schema have no code yet.

## Implemented

- **Auth:** login, refresh-token rotation, logout, change password, bcrypt (cost 12), lockout after 5 failures, `tokenVersion` revocation, forced first-login password change.
- **Authorization:** permission middleware driven by the role/permission matrix (9 roles, 74 permissions), read-only mode for employees on leave.
- **Patients:** list/search, get, create, update, archive.
- **Staff:** list, create (doctor or nurse plus profile and employment history), department list.
- **Appointments:** book, list, view, edit, cancel, reschedule (creates a linked new appointment), status transitions, available doctors, status history.
- **Dashboard:** counts and recent patients.
- **Frontend:** login, password change, dashboard, patients, staff (one 1,162-line `App.jsx`).

## Not implemented

Appointments UI, admissions and beds, pharmacy, laboratory, billing, insurance, emergency and ambulance, HR attendance and leave, notifications, document upload and storage, staff login-account management, tests, CI.

## Database and migration findings (files only)

- Migrations on disk: `20261124171339_init` (72 tables, no triggers or CHECK rules) and `20261125090000_document_storage_security` (adds 3 enums, new `documents` columns, `document_access_logs`, PDF links on prescriptions and discharge summaries, plus the safety rules from `manual-constraints.sql`).
- **Drift (resolved in Phase 1; text below describes the state before):** `schema.prisma` contained none of the second migration's additions (no `DocumentAccessLog`, `DocumentCategory`, `DocumentStatus`, `DocumentAction`, no `bucket`/`category`/`status` fields, no `pdfDocumentId`). It declares 72 models while the migrated database should have 73 tables. After the migration, `documents.bucket` and `documents.category` are NOT NULL without defaults, so a Prisma insert into `documents` using the current schema would fail.
- `schema-backup.prisma` is a differently ordered, more heavily commented copy of the same 72-model design. It has the same drift. Which file is canonical has not been decided.
- The safety rules (delete-blocking triggers, append-only audit log, CHECK constraints) exist only in the second migration and `docs/manual-constraints.sql`. The init migration has none.
- `uq_doctor_no_double_booking` is unique on `(doctorId, scheduledStart)` only, so it catches identical start times but not overlapping ranges.
- Whether either migration has been applied to Neon is **unknown**. `prisma migrate status` is the safe check and was not run.
- Statements in older docs that the SQL was "tested on PGlite" are claims in the files and were not re-verified.

## Security and correctness findings

See the Phase 0 audit report. Highest priority: schema drift; staff cannot log in; `ASSIGNED`/`OWN` scopes enforced only on appointment read paths; double-booking window; hardcoded dev-tunnel API URL and CORS origins; no audit-log writes; no `trust proxy` setting (shared rate-limit bucket behind a proxy); sessions lost on page reload; no tests.

## Documentation inconsistencies to fix later

- `README-FINAL-DELIVERY.txt` says appointments are not registered, but they are. It also says the UI opens on port 5174 while `START-MEDICARE.ps1` opens 5173.
- `docs/FOLDER_STRUCTURE.md` and `docs/DATABASE_DESIGN.md` describe the Stage 2 design, not the current code.

## Conclusion

Database design: substantial, reconciliation with migrations needed.
Application: partly built, usable for development only.
Production or real patient data: not ready.
