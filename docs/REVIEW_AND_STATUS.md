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

Appointments UI, admissions and beds, pharmacy, laboratory, billing, insurance, emergency and ambulance, HR attendance and leave, notifications, document upload and storage, staff login-account management, CI. (A backend unit/API test suite using a fake database now exists: `npm test`.)

## Database and migration findings (files only)

- Migrations on disk: `20261124171339_init` (72 tables, no triggers or CHECK rules) and `20261125090000_document_storage_security` (adds 3 enums, new `documents` columns, `document_access_logs`, PDF links on prescriptions and discharge summaries, plus the safety rules from `manual-constraints.sql`).
- **Drift (resolved in Phase 1; text below describes the state before):** `schema.prisma` contained none of the second migration's additions (no `DocumentAccessLog`, `DocumentCategory`, `DocumentStatus`, `DocumentAction`, no `bucket`/`category`/`status` fields, no `pdfDocumentId`). It declares 72 models while the migrated database should have 73 tables. After the migration, `documents.bucket` and `documents.category` are NOT NULL without defaults, so a Prisma insert into `documents` using the current schema would fail.
- `schema-backup.prisma` is a differently ordered, more heavily commented copy of the same 72-model design. It has the same drift. Which file is canonical has not been decided.
- The safety rules (delete-blocking triggers, append-only audit log, CHECK constraints) exist only in the second migration and `docs/manual-constraints.sql`. The init migration has none.
- `uq_doctor_no_double_booking` is unique on `(doctorId, scheduledStart)` only, so it catches identical start times but not overlapping ranges.
- Whether either migration has been applied to Neon is **unknown**. `prisma migrate status` is the safe check and was not run.
- Statements in older docs that the SQL was "tested on PGlite" are claims in the files and were not re-verified.

## Phase 2: security and correctness fixes (completed 2026-11-28)

Branch `chore/phase2-security-fixes`, five commits. No database command was run, no migration was created, no dependency was added or upgraded, and `.env` was not read or changed. Verified with `npm run check` (44 files, syntax OK) and `npm test` (35 tests, all passing; they use an in-memory fake database, so they do not exercise real PostgreSQL). The frontend still builds.

**Application structure and configuration**
- `app.js` (Express app, no `.env`) split from `server.js` (loads `.env`, validates required variables by name only, graceful shutdown).
- CORS origins read from `CORS_ORIGINS` (comma separated); the previous list is still the fallback. `TRUST_PROXY` (hop count) is supported. `HOSPITAL_TIMEZONE` (default `Asia/Kolkata`) controls "today".
- Global API rate limit; request logs no longer include query strings (they can hold patient search terms).
- One error middleware: Zod, Prisma (duplicate, not found, related-record, write-conflict) and malformed-JSON errors map to proper 4xx responses; unknown errors return a generic 500.

**Authentication**
- Same failure response for unknown email, wrong password, inactive account and locked account (the lock is revealed only to someone who supplies the correct password); constant-time comparison for unknown emails.
- Failed-attempt counter restarts after a lock expires (previously one wrong attempt re-locked immediately).
- Refresh-token reuse detection ends all sessions of that user; Origin check on refresh and logout; HS256 pinned; per-user limit on change-password; 72-byte password limit; refresh response now includes permissions and `mustChangePassword`.

**Authorization**
- `ASSIGNED` scope enforced on patient list/view/update/archive and on every appointment route. Doctors are "assigned" per `docs/PERMISSIONS.md`. Other roles with `ASSIGNED` see no patients until their modules exist (fail closed). Out-of-scope records return 404 (patients) or 403 (appointments).
- Dashboard no longer shows patient names to roles without `patients:read: ALL`.
- Malformed ids return 400 before reaching the database; list queries and date filters are validated.

**Appointments**
- Bookings, edits and reschedules take a per-doctor row lock (`SELECT ... FOR UPDATE` on `doctor_profiles`), closing the race in the overlap check. No schema change.
- The database's same-start-time rule now returns 409 instead of 500; reschedule frees the old slot before booking the new one; edit uses an explicit field list and validates the department; a future time is only required when the time changes; no-show cannot be set before the start; duration must be 5 minutes to 12 hours.

**Audit logging**
- Best-effort writes to `audit_logs` (never blocks a request, no patient data in the payload) for login, failed login, lockout, refresh reuse, password change, permission denial, patient create/view/list/update/archive, staff create/list and every appointment action.

**Other**
- Patient input: birth date must be real, not in the future, not before 1900; phone format; email lower-cased; UHID collisions retried on the unique index. Staff input: phone and date checks, duplicate registration-number checks, crypto-random employee codes.
- Dashboard "today" uses the hospital time zone and excludes cancelled and rescheduled appointments.
- `departments-seed.js` now exits non-zero on failure; `reset-admin-password.js` accepts an email argument (same default).
- Frontend API URL read from `VITE_API_URL` (old tunnel URL is the fallback).

### Document upload review
There is no document upload, download or storage code in the backend (no routes, storage client or upload middleware), so there was nothing to fix. The schema and migration are ready (`documents`, `document_access_logs`, quarantine status). When this is built it needs: private bucket with short-lived signed URLs, server-side type/size/signature checks and malware scanning, permission plus scope checks per document category, and a `document_access_logs` row for every view, download and denial.

### Unresolved after Phase 2
1. **Database-level overlap protection needs a migration (not done, needs approval).** The row lock closes the race for requests through this API, but the database still only blocks identical start times. A PostgreSQL exclusion constraint on `(doctorId, tstzrange(scheduledStart, scheduledEnd))` would protect against any other writer. It requires the `btree_gist` extension and a new migration; risk: it fails if existing rows already overlap, so a read-only check of existing data is needed first.
2. **Staff still cannot log in.** No account-creation endpoint (`staff:manage_account`); planned for Phase 3.
3. **Nurse, pharmacist and lab-technician `ASSIGNED` access** to patients is denied until ward, prescription and lab modules exist. Nurses who could previously list all patients now see none.
4. **No dashboard permission key** exists in the permission matrix; adding one means changing seed data (a database write), so the dashboard is still open to any signed-in user, with sensitive parts hidden as above.
5. **Frontend** still loses the session on reload (does not call `/auth/refresh`), is one large file, and has no appointments screen. Cross-site cookies between the frontend origin and a different API host need review before deployment.
6. Appointments cannot be booked in the past or "now", so walk-ins need a separate path. Archiving a patient with active appointments is still allowed.
7. Audit entries for patient and appointment views are written on every access (volume will grow; add retention and an index review before production). Staff list, department list and doctor list responses are not field-minimised.
8. Real-database behaviour is untested: the tests use a fake database, and whether either migration is applied to Neon is still unknown.
9. Dependencies were not audited (`npm audit` was not run).
10. `README-FINAL-DELIVERY.txt` and `docs/FOLDER_STRUCTURE.md` are still out of date.

## Documentation inconsistencies to fix later

- `README-FINAL-DELIVERY.txt` says appointments are not registered, but they are. It also says the UI opens on port 5174 while `START-MEDICARE.ps1` opens 5173.
- `docs/FOLDER_STRUCTURE.md` and `docs/DATABASE_DESIGN.md` describe the Stage 2 design, not the current code.

## Conclusion

Database design: substantial, reconciliation with migrations needed.
Application: partly built, usable for development only.
Production or real patient data: not ready.

## Update 2026-11-28 (later): modules, documents, admissions, insurance

- **Endpoint errors:** the 61 frontend API calls all match mounted backend routes. "API endpoint not found" on newer modules came from an older backend process still holding port 5000. `npm start` now detects busy ports reliably on Windows, verifies `/api/health` lists every module, and `npm run stop` ends old copies.
- **Added:** pharmacy, laboratory, billing, doctor/nurse directory with availability, patient documents (private local storage, content-checked uploads, access log), admissions with bed locking and transfers, discharge summaries (printable), insurance (providers, policies, staff-recorded eligibility, pre-authorizations, claims, settlements posted to invoices as INSURANCE payments).
- **Migrations 3 and 4** (additive only): enum values; `patient_documents`, `insurance_verifications`, `insurance_preauthorizations`, `insurance_preauth_events`, `insurance_settlements`, new columns on admissions, beds, discharge summaries, providers, policies and claims, plus delete-protection triggers, amount checks and a one-open-admission-per-patient index.
- **Demo data:** `npm run seed:demo` (idempotent, guarded).
- **Tests:** 68 backend tests against an in-memory fake database. Real-database behaviour is checked separately by running the application against Neon.
- **Still open:** nurse and "assigned" scopes for non-doctors, staff login accounts, emergency/ambulance/inventory/analytics modules, virus scanning of uploads, production hardening.

## Update 2026-11-29: Phase 1 completed and final review

- **Phase 1 features added** (each its own commit): Audit Log viewer, session management, staff account management, doctor and nurse patient scope with ward assignments.
- **Added in the final pass:** patient record checklist by type, printable registration form, prescription, invoice, receipt and lab report, clinical record (vital signs, medical history), pharmacy expiry filters, wider dashboard, backup and recovery guide, feature status and next-phase requirement documents.
- **Security fixes found by review:** a search term replaced a doctor's own scope on the discharge list; a doctor lost access to an admitted patient once treatment started; malformed staff ids reached the database layer; the permission matrix gave HR Manager staff write permissions. All fixed and tested. The live database may still hold the old HR rows: see NEXT_PHASE_REQUIREMENTS.md section D.
- **Dependencies audited:** frontend 0 vulnerabilities; backend 6 (4 high, 2 moderate), all in the Prisma command-line tool and the nodemon file watcher, fixed only by a Prisma 7 major upgrade. Not applied.
- **Tests:** 160 backend tests pass, syntax check and frontend build pass. They use a fake database; nothing from this phase has been run against Neon. Items 2, 3, 8 and 9 of the earlier "still open" list are resolved or superseded: see `docs/FEATURE_STATUS.md` for the current state.
- **Migrations:** none added. No migration, seed or write against Neon was run in this phase.

## Update 2026-11-30: move from PostgreSQL (Neon) to SQLite

- Work is on the branch `feature/sqlite-migration`; the PostgreSQL version stays on `chore/phase2-security-fixes`. The Neon database was not touched. See `docs/SQLITE_MIGRATION.md`.
- **Done:** SQLite schema and two migrations (baseline with the 24 CHECK rules; integrity with 6 partial unique indexes and 29 triggers), start-up checks that refuse to run without the file or any protection, one-connection configuration with WAL, date-only guard, replacement of row locks and case-insensitive search, seed and deployment script changes, `npm run db:check` and `npm run db:backup`, new backup and recovery guide.
- **Tests:** 277 backend tests pass. The `sqlite-integrity`, `sqlite-app` and `sqlite-config` suites run against a real temporary SQLite file and cover every protection, the money rules (rounding, partial payments, overpayment, concurrent payments, insurance settlements), concurrent bookings and admissions, the nurse ward scope, sessions, audit and documents. A run against deliberately broken migrations fails as it should.
- **Found and fixed:** the Phase 1 ward assignment code allowed several open wards per nurse, which the database (as in PostgreSQL) forbids; it now keeps the database rule and says so clearly.
- **Final step done:** the database `C:\ProgramData\MedicareHMS\dev.db` was created, the installed Prisma client switched, and the system data seeded (no demo data). The first administrator is created by the owner at a hidden password prompt.
