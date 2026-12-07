# Medicare HMS V2

A hospital management system: patients, appointments, admissions and discharge, doctors and nurses, pharmacy, laboratory, billing, insurance and patient documents, with role-based access.

> **Status: a complete demonstration build. Not for real patient data** until a security, privacy and clinical review has been done (see "Limitations").

## Technology

| Part | Stack |
|---|---|
| Backend | Node.js, Express 5, Prisma 6.19, SQLite, JWT (access token + rotating refresh cookie), Zod, bcrypt |
| Frontend | React 19, Vite (no router or UI library: a small hash router and shared components) |
| Database | A local SQLite file, 79 tables, two Prisma migrations (a baseline and the integrity rules). The earlier PostgreSQL (Neon) version is kept in `backend/prisma/postgres/` |
| Tests | `node:test`: most use an in-memory fake database; the SQLite suites use a real temporary SQLite file |

## Quick start

Requires Node.js 20 or newer. The database is a single local SQLite file: there is no database server to install. It is created by the migrations (see "Database") and must live **outside OneDrive or any synced folder**, for example `C:/ProgramData/MedicareHMS/dev.db`.

> **Status of the SQLite switch.** The database file `C:/ProgramData/MedicareHMS/dev.db` has been created and seeded with the system data (roles, permissions and the 11 departments), with no demo records. See `docs/SQLITE_MIGRATION.md`. The installed Prisma client is the SQLite one; after pulling these changes on another computer run `npx prisma generate` in `backend/` (with no server running) and `npm run prisma:deploy`.

```powershell
npm run setup
```

Create `backend/.env` (see "Environment"), apply the database migrations, then:

```powershell
npm start
```

- Frontend: <http://localhost:5173>
- Backend health: <http://localhost:5000/api/health>

`npm start` runs both servers, refuses to start if port 5000 or 5173 is already in use (and names the process), and checks that the backend answering on 5000 is the one it just started. If an old copy is still running:

```powershell
npm run stop
```

## Environment (`backend/.env`, never committed)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | SQLite file address (required), for example `file:C:/ProgramData/MedicareHMS/dev.db`. A PostgreSQL address is refused at start-up. A relative path is resolved against `backend/prisma/` |
| `JWT_ACCESS_SECRET` | Long random value, at least 32 characters (required) |
| `JWT_REFRESH_SECRET` | Long random value |
| `PORT` | Backend port (default 5000) |
| `CORS_ORIGINS` | Optional, comma-separated. A development list is used if unset |
| `TRUST_PROXY` | Optional, number of reverse-proxy hops |
| `HOSPITAL_TIMEZONE` | Optional, default `Asia/Kolkata` |
| `DOCUMENT_STORAGE_DIR` | Optional, where uploaded patient files are kept (default `backend/storage/patient-documents`) |
| `NODE_ENV` | Set to `production` on a deployed server |
| `COOKIE_SAMESITE` / `COOKIE_SECURE` | Refresh-token cookie. Default `lax`, secure in production. Use `none` + HTTPS only if the frontend is on a different site from the API |
| `SERVE_FRONTEND` | `true` makes the backend also serve the built frontend (one address for page and API) |
| `PUBLIC_REGISTRATION` | `off` switches self-registration off (default on) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `APP_PUBLIC_URL` | Password reset email. `SMTP_HOST`, `MAIL_FROM` and `APP_PUBLIC_URL` are required to enable it |

See `backend/.env.example` for a commented template. Secrets are never printed by the application.

The frontend calls the same-origin `/api`, which Vite forwards to the backend in development. Set `VITE_API_URL` (a full URL ending in `/api`) only if the API is hosted elsewhere.

## Database

Run these from `backend/` (or use the root shortcuts).

```powershell
npm run prisma:status
```

```powershell
npm run prisma:deploy
```

- Use only `migrate deploy` on the real database. Never `migrate dev`, `migrate reset` or `db push`.
- There are two migrations: the baseline (all tables, with the CHECK rules) and the integrity migration (the "only one current ..." indexes and the triggers). Delete protection and append-only logs are enforced in the database itself: records are archived or changed in status, never deleted, and the audit log can be added to but never edited.
- The server checks at start-up that the file exists, that every migration is applied and that every protection is present, and refuses to run otherwise. `npm run db:check` does the same checks (read-only) while the server runs.
- Back up the file before any migration: see `docs/BACKUP_AND_RECOVERY.md`.
- First-time roles, permissions and departments:

```powershell
npm run seed:system
```

```powershell
node prisma/seed/departments-seed.js
```

## Administrator login

Create the first administrator. The password is typed at a hidden prompt (so characters such as `$` are never altered by the shell):

```powershell
$env:BOOTSTRAP_ADMIN_EMAIL="admin@hospital.me"; $env:BOOTSTRAP_ADMIN_NAME="System Administrator"
```

```powershell
node prisma/seed/bootstrap-admin.js
```

The first sign-in requires a password change. To reset an administrator password later: `node prisma/seed/reset-admin-password.js admin@hospital.me`.

## Sign-in, registration and password recovery

The login page has **Register new user** and **Forgot password**, a Show/Hide control on every password box, and works on phones.

- **Registration** creates an account with the restricted `PATIENT` role, which holds **no permissions**. The account can sign in but sees only a "waiting for access" page. Staff accounts (doctors, nurses, administrators...) are never created by public registration. Registration refuses to run if someone has granted that role permissions. Switch it off with `PUBLIC_REGISTRATION=off`.
- **Forgot password** emails a single-use link that expires in 30 minutes. Only a hash of the link's token is stored, the answer is identical for every address (it never reveals whether an account exists), requests are rate limited, and no password is ever emailed. Using the link ends every signed-in session.
- **Email is not faked.** Until `SMTP_HOST`, `MAIL_FROM` and `APP_PUBLIC_URL` are set, "Forgot password" says plainly that email is not set up and asks the user to contact an administrator.
- Sign-in failures are recorded for diagnosis (the device type, and a short tag of the address instead of the address itself).
- These features need migrations 5 and 6 (`PATIENT` role value, `password_reset_tokens` table). Apply them with `npm run prisma:deploy` from `backend/`.

## Demonstration data

```powershell
npm run seed:demo
```

Adds fictional records: 15 patients, 6 doctors, 8 nurses, 15 appointments, 15 medicines with stock, 10 lab tests and 8 lab orders, 5 prescriptions, 10 invoices with payments, 4 wards with 18 beds, 5 insurers, 10 policies, 5 admissions (3 discharged), 5 pre-authorizations, 5 claims, and 8 placeholder documents.

- Safe to run repeatedly: every record has a fixed `DEMO` identifier and is created only if missing. Nothing is deleted or changed, and the administrator account is never touched.
- It refuses production, asks you to type the database name (or pass `--yes`), and prints only the database name and a masked host.
- `npm run seed:demo -- --check` shows what exists and writes nothing.
- Records are created through the application's own services, so stock, invoice totals, bed occupancy and insurance rules are applied to demo data too.
- On a local SQLite file it takes a few seconds.

## Modules

| Module | What it does |
|---|---|
| Dashboard | Live counts and role-aware widgets (patients, appointments, admissions and bed occupancy, insurance, pharmacy alerts, lab, billing) |
| Patients | Register, search, edit, archive; profile with a clinical record (vital signs, medical history), documents, admissions, prescriptions, invoices and insurance; printable registration form |
| Appointments | Book, reschedule, cancel, track status; doctor availability; conflicts prevented |
| Admissions | Admit with ward, room and bed; bed locking; bed moves; wards and beds management |
| Discharge Management | Discharge summary, history, printable summary |
| Doctors / Nurses | Directory, profiles, weekly availability |
| Pharmacy | Medicines, categories, stock receipts and adjustments, prescriptions (printable), first-expiry-first-out dispensing, low-stock and expiry filters |
| Laboratory | Test catalogue, orders, sample collection, results, verification, printable report |
| Billing | Invoices from real charges, payments, balances (overpayment refused), printable invoice and payment receipt |
| Insurance | Providers, policies, staff-recorded eligibility, pre-authorizations, claims, settlements |
| Patient documents | Upload PDF/JPG/PNG (file picker or phone camera), a record checklist by type, preview, download, history, private storage |
| Audit Log | Read-only trail of who did what, with filters and CSV export (Super Admin and Hospital Admin) |
| My Sessions | Every signed-in user can see their devices and sign out one or all others |
| Staff accounts | Super Admin and Hospital Admin create logins for staff (one-time password), activate, deactivate, change role, reset password, end sessions; nurse ward assignments |

Insurance is an **internal workflow**. Nothing is sent to an insurer, and eligibility is recorded by staff, not checked live. External submission needs an authorised insurer integration.

## Roles

Access is enforced by the backend on every request (see `docs/PERMISSIONS.md` and `backend/prisma/permissions.matrix.json`). Roles: Super Admin, Hospital Admin, Doctor, Nurse, Receptionist, Pharmacist, Lab Technician, Accountant (billing), HR Manager. The sidebar only shows what a role may open, but hiding is cosmetic.

**Who sees which patients.** Doctors see their assigned patients. A nurse sees only the patients currently admitted to a ward they are assigned to (an administrator assigns wards on the nurse's profile; ending an assignment keeps it as history). Nurses see nothing until they are assigned. Receptionists, accountants and administrators see all patients, but only roles holding `reports:read` (doctors, nurses, lab technicians, administrators) see clinical records such as vital signs and medical history. HR Manager can read staff information but cannot change staff records or accounts. Super Admin accounts cannot be changed through the application.

Patient documents are checked per category: clinical files follow the `reports` permissions, admission and discharge files follow admissions and discharge, insurance files follow insurance. Only an administrator can remove a document, and removal keeps the record. Every upload, view, download, denial and removal is logged.

## Patient records and printing

Each patient's **Documents** tab is organised by record type: registration forms, admission forms, discharge summaries, doctor prescriptions, laboratory reports, medical reports, consent forms, insurance documents, previous medical records and other documents. It shows how many files exist for each type (only types the user may see), filters the list by type, and links to the records the system generates itself. The **Clinical record** tab holds vital signs (with screening flags) and medical history; entries are added, never edited or deleted.

Printable records use the browser's print dialog, so **Print / save as PDF** works without any extra software: patient registration form, prescription, invoice, payment receipt, laboratory report and discharge summary. Billing receipts are printed from each invoice rather than uploaded (an uploadable category would need a database change: see `docs/NEXT_PHASE_REQUIREMENTS.md`).

## Documentation

- `docs/FEATURE_STATUS.md`: what is complete, partial and missing, and the evidence for each
- `docs/NEXT_PHASE_REQUIREMENTS.md`: what each missing feature needs (migrations, accounts, decisions)
- `docs/BACKUP_AND_RECOVERY.md`: backing up and restoring the database and the uploaded files
- `docs/PERMISSIONS.md`: roles, permissions and scope rules
- `docs/REVIEW_AND_STATUS.md`: review history

## Tests

From `backend/`:

```powershell
npm run check
```

```powershell
npm test
```

Most tests use an in-memory fake database, so they cover routes, permissions and business rules but not real database behaviour. Three suites (`sqlite-integrity`, `sqlite-app`, `sqlite-config`) build a **real temporary SQLite file** with the real migrations and check every database protection, the application's real queries, money arithmetic and the nurse patient scope. The temporary files are removed afterwards. No test reads `.env`, touches the real database or contacts Neon. The frontend build check is `npm run build` from the project root.

## Deploying to a public address

Two layouts work. The first is simplest.

**A. One address for page and API (recommended).** Build the frontend, then let the backend serve it:

```powershell
npm run build
```

On the server set `NODE_ENV=production`, `SERVE_FRONTEND=true`, `DATABASE_URL` (a SQLite file on a persistent local disk of that server), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `TRUST_PROXY=1` (one hosting proxy in front), and start with `npm run start` from `backend/`. No `VITE_API_URL`, `CORS_ORIGINS` or cookie settings are needed.

**B. Frontend and API on different addresses.** Build the frontend with `VITE_API_URL=https://api.example.com/api` (see `frontend/frontend/.env.production.example`; it is baked in at build time). On the API server also set `CORS_ORIGINS=https://app.example.com`, `COOKIE_SAMESITE=none` and `COOKIE_SECURE=true` (HTTPS is required), and `TRUST_PROXY=1`.

Either way, the production build contains no `localhost` address.

**Check a deployment** from any computer with the project. This never signs in and never sends a password:

```powershell
npm run check:deploy -- https://your-public-address
```

It reports whether the API is reachable at that address, whether the server uses the same database as `backend/.env`, whether it can reach it, whether CORS and the session cookie suit the page address, and whether email is configured. A server pointing at a different (for example empty) database is the classic reason every sign-in says "Invalid login credentials or account access is unavailable": the account simply does not exist there.

Run the database migrations against the production database with `npm run prisma:deploy` before first use, and create the administrator there (see "Administrator login"). Take a backup first and plan how uploaded files survive redeploys: see `docs/BACKUP_AND_RECOVERY.md`.

## Troubleshooting

- **"Invalid login credentials or account access is unavailable"** is the same message for a wrong password, an unknown address, an inactive account and (until the password is also correct) a locked one, by design. Check in order: the address and password (use Show), whether five wrong attempts locked it (15 minutes), and whether the server uses the right database (`npm run check:deploy`). The sign-in events (`LOGIN_FAILED`, `LOGIN_FAILED_UNKNOWN`) are in the audit log with the device type, which shows whether attempts from a phone reached the server at all.

- **"API endpoint not found" on Pharmacy, Laboratory, Billing, Admissions, Insurance**: an old backend process is still on port 5000. Run `npm run stop`, then `npm start`. `http://localhost:5000/api/health` lists the modules the running backend has.
- **"The database file was not found" / "has no migration history" / "protections are missing"** at start-up: the SQLite file has not been created or migrated, or a protection was dropped. Run `npm run prisma:deploy` from `backend/` (create the folder first), then `npm run db:check`. Nothing creates the file automatically, so a wrong path is never mistaken for an empty hospital.
- **"database is locked"**: another program has the file open for writing (a backup tool, a second server, a sync client). Close it; keep the file outside OneDrive.
- **`prisma generate` fails with EPERM on Windows**: a server is holding the engine file. Stop it first.

## Limitations

- Doctors and nurses have an "assigned" rule (a nurse sees the patients admitted to the wards they are currently assigned to). Pharmacists and lab technicians limited to "assigned" records still see no patients, and outpatient access for nurses (explicit assignment) is not built.
- Staff logins are created by a Super Admin or Hospital Admin from the staff profile (one-time temporary password, changed at first sign-in). Only doctors and nurses can be registered in the screens so far, so the other staff types cannot get logins yet. Nurse-to-patient assignment is not built.
- Emergency, ambulance, inventory/supplier, notifications and analytics modules from the original design are not built.
- Uploaded files are not virus-scanned. They are validated by content type and kept private on the server's disk, which must be backed up with the database.
- The SQLite file and the stored files are a development setup. SQLite allows one writer at a time, which suits one hospital server, not several servers sharing a file. A production deployment needs backups, disk encryption (for example BitLocker), HTTPS, hardening and a compliance review.

## Folder guide

- `backend/` Express API, Prisma schema and migrations, seeds, SQL checks, tests
- `frontend/frontend/` the React app (`frontend/` also holds an unused TypeScript starter)
- `scripts/` `npm start` / `npm run stop` helpers
- `docs/` design, permissions, status review
- `legacy-v1/` the original MongoDB application, kept unchanged and unconnected

## Source control

Work happens on branches, committed in logical steps. File backups taken before major changes are in `.backups/` (git-ignored).
