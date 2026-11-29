# What the remaining features need

Nothing here has been started, because each item needs a database change, an outside account, or a design decision that should not be made silently. For every item: what exists, what is needed, and the risk. **No migration in this list has been applied or run.** Migrations in this project are additive only and are applied with `npm run prisma:deploy`, after a backup (see BACKUP_AND_RECOVERY.md).

Effort: S = a day or less, M = a few days, L = a week or more.

## A. Needs a database migration

| # | Feature | Change | Notes | Effort |
|---|---|---|---|---|
| A1 | Uploadable **billing receipt** documents | Add the value `BILLING_RECEIPT` to the enum `DocumentCategory` (its own migration, like earlier enum additions). Then add one line to `CATEGORY_RULES` in `documents.service.js` (read `billing:read`, upload `billing:payment`) and one entry in `RECORD_TYPES`. | Code must not reference the new value before the migration is applied, or listing documents fails. Printed receipts already work without it. | S |
| A2 | **Patient portal** (patients sign in and see their own records) | A nullable unique `patientId` on `user_accounts` linking a login to a patient; portal permissions; routes that always filter by the signed-in patient; email verification of the address on the patient record before linking. | The restricted `PATIENT` role and registration already exist and carry no permissions. Strict data scoping is the whole risk: every portal query must be tested for cross-patient leaks. | L |
| A3 | **Email verification** for self-registration and **two-factor sign-in** | New tables for verification tokens and for authenticator secrets and recovery codes. | Needs SMTP for verification (below). | M each |
| A4 | **Online appointment booking** | A way to mark a doctor's slots as bookable online and a booking source on appointments. Depends on A2. | | M |
| A5 | **Online payment** | A payment-intent table, a webhook-event table (for idempotency) and a payment provider account (Razorpay or Stripe). Use the provider's **test mode** and its published test cards first. Webhooks must verify the provider's signature. | Nothing is built for money movement. Needs your provider account and keys, stored only in `.env`. | L |
| A6 | **Telemedicine** | A video provider or a meeting-link policy, consent capture, and a visit mode on appointments. | Clinical, legal and privacy review first. | L |
| A7 | **Multi-branch** | A `Branch` model and a `branchId` on most tables (about 25), a backfill for existing rows, and every query scoped by branch. | The largest change in the project and touches every module. Needs its own design and a staging database. | L+ |

## B. Tables and permissions already exist: only endpoints and screens are missing

No schema change. Each can be built as its own module with the same pattern as Audit, Sessions and EMR (service, routes, tests, page).

| # | Feature | Existing models | Existing permissions | Effort |
|---|---|---|---|---|
| B1 | Emergency management | `EmergencyCase` | `emergency:read`, `emergency:manage` | M |
| B2 | Ambulance management | `Ambulance`, `AmbulanceTrip` | `ambulance:read`, `ambulance:manage` | M |
| B3 | Attendance, shifts and leave | `Attendance`, `ShiftAssignment`, `LeaveRecord` | `hr:attendance_*`, `hr:shifts_*`, `hr:leave_*` | M |
| B4 | Suppliers, purchase orders, goods received | `Supplier`, `PurchaseOrder`, `PurchaseOrderItem`, `StockMovement` | `inventory:read`, `inventory:manage`, `purchasing:manage` | M |
| B5 | In-app notifications (bell) with appointment, low-stock and expiry alerts | `Notification`, `NotificationRecipient`, `MessageLog`, `AppointmentReminder` | `notifications:read` | M |
| B6 | Patient feedback | `Feedback` | `feedback:create`, `feedback:manage` | S |
| B7 | Nursing notes and recovery log | `NursingNote`, `RecoveryLog` | `recovery:record` (nursing notes need a permission decision) | S |
| B8 | Doctor visit notes and diagnoses, patient timeline | `MedicalReport`, `MedicalHistoryEntry` (history exists), `Appointment` | `medical_history:write`, `reports:*` | M |
| B9 | Staff editing and employment status changes | `Employee`, `EmploymentHistory` | `staff:update`, `staff:change_status` | S |
| B10 | Refund and expense screens | `Refund`, `Expense` | `billing:refund_request`, `billing:refund_approve`. Expenses have no permission key yet: adding one is a permission-seed change (a database write) | M |
| B11 | Reports and analytics with trends and CSV export | Reads existing tables | `analytics:*`, `exports:data` | M |
| B12 | Doctor portal | Reuses doctor scope and existing screens | none new | S once staff logins exist |
| B13 | Pharmacist and lab-technician "assigned" scope | `Prescription`, `LabOrder` | existing `ASSIGNED` rows | S each |

## C. Needs something from you (outside the code)

| Need | Used by | What to provide |
|---|---|---|
| **SMTP account** | Password reset email, B5 email alerts, A3 | `SMTP_HOST`, `MAIL_FROM`, `APP_PUBLIC_URL`, and `SMTP_USER` / `SMTP_PASS` if required, set in `backend/.env`. Until then "Forgot password" says plainly that email is not set up. |
| **Payment provider account** | A5 | Test-mode keys first; webhook URL reachable from the internet |
| **Persistent storage on the host** | Uploaded patient files | A persistent disk or volume for `DOCUMENT_STORAGE_DIR`, or a decision to move to object storage |
| **PDF generation choice** | Server-made PDFs | Approval for one dependency (for example `pdfkit`), or keep browser print. The columns `pdfDocumentId` on prescriptions and discharge summaries already exist for storing the result |
| **Antivirus scanning** | Uploaded files | A scanner service (for example ClamAV) if required by policy |

## D. Database clean-up awaiting your approval

The permission matrix no longer gives HR Manager the five staff write permissions, and the backend refuses HR regardless. A database seeded earlier still holds those rows, because the seed only adds. To remove them, **after a backup and with your approval**, run this once against the production database:

```sql
DELETE FROM role_permissions
WHERE "roleId" = (SELECT id FROM roles WHERE key = 'HR_MANAGER')
  AND "permissionId" IN (SELECT id FROM permissions WHERE key IN
    ('staff:create', 'staff:update', 'staff:change_status', 'staff:manage_account', 'staff:reassign_duties'));
```

Check first with the same statement as a `SELECT`. This is optional hardening; nothing depends on it.

## E. Dependency vulnerabilities (npm audit, 2026-11-29)

- Frontend: 0 vulnerabilities.
- Backend, runtime and tooling: 6 reported (4 high, 2 moderate). All come from build and command-line tools, not from code that handles requests:
  - `prisma` (the CLI) → `@prisma/config` → `deepmerge-ts` and `effect` (4 high): fixed only by Prisma 7, a major upgrade. The running application uses `@prisma/client`, which is not affected by these advisories.
  - `nodemon` → `minimatch` (2 moderate): a development-only file watcher.
  Plan the Prisma 7 upgrade as its own task on a staging database. Do not run `npm audit fix --force` against this project.
