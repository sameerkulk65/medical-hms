# Medicare HMS – Database Design (Stage 2)

PostgreSQL, described with Prisma in `backend/prisma/schema.prisma`.
**72 tables, 51 fixed-choice lists (enums).** Nothing here has been created in any database yet.

## How to read this in plain language

- A **table** is a spreadsheet with one kind of thing per row (one row = one patient, one invoice, one doctor…).
- A **foreign key** is a link: an appointment row stores *which* patient and *which* doctor, so the database can check the link is real.
- **Restrict** (used almost everywhere) means: "you may not delete this row while other rows still point to it". It is how history is protected.
- An **enum** is a fixed list of allowed values, such as `ACTIVE / ON_LEAVE / INACTIVE / RESIGNED / SUSPENDED`. The database rejects anything else.

## The 5 big design rules

1. **One `employees` table for all staff.** Doctors and nurses get extra detail in `doctor_profiles` / `nurse_profiles`. Nobody is stored twice.
2. **Staff are never deleted.** They get a status, a departure date and a reason; their old appointments, prescriptions and shifts keep pointing to them.
3. **No staff are built into the application.** The schema only describes the shape. Staff exist only when an authorised person types them in.
4. **History is separate from "now".** Bed stays, doctor assignments, ward assignments and status changes are stored as rows with start and end dates, so you can always see who was where and when.
5. **Money is exact.** All amounts use `Decimal(12,2)`, never floating-point, and payments and refunds are separate rows.

## Tables, in plain language

### 1. Login, roles and audit (7 tables)
| Table | What it holds |
|---|---|
| `roles` | The 9 roles (Super Admin … HR Manager). |
| `permissions` | Every individual action, e.g. `patients:read`, `staff:change_status` (74 of them). |
| `role_permissions` | Which role may do which action, and whether on **all** records, **assigned** ones or **own** ones. |
| `user_accounts` | A login: email, password hash, role, active flag and a **tokenVersion**. Raising tokenVersion instantly cancels every login token already issued, which is how a resigned employee loses access. Linked one-to-one to an employee. |
| `refresh_tokens` | Long-lived sign-in tokens (stored only as hashes) that can be revoked. |
| `dashboard_preferences` | Each user's theme and chosen dashboard widgets. |
| `audit_logs` | Who did what and when (before/after values). Append-only. |

### 2. Hospital set-up (4 tables)
`hospital_settings` (one row: name "Medicare HMS", currency, the 200 / 500 pharmacy thresholds, 60-day expiry warning), `departments`, `number_sequences` (safe counters for INV-2026-000123 style numbers), `documents` (details of uploaded files; the files themselves go to file storage).

### 3. Employees (7 tables)
| Table | What it holds |
|---|---|
| `employees` | **Everyone who works here**: code, type, name, contact, qualification, photo, department, **status**, joining date, departure date and reason, archived flag. Email is unique. |
| `doctor_profiles` | Doctor-only details: specialization, **medical registration number (unique, so the same doctor can't be added twice)**, OPD room, consultation fee, "accepts appointments" switch. |
| `doctor_schedules` | Weekly availability blocks (day, start, end, slot length). |
| `nurse_profiles` | Nurse-only details: nursing qualification, registration number (unique when given), experience, shifts she can work. |
| `nurse_ward_assignments` | Which ward a nurse is in, with start and end dates. Current ward = row with no end date. |
| `employment_history` | Every join, status change, department transfer, resignation and re-hire, with who did it and why. |
| `employee_documents` | Degree certificates, ID proofs, contracts. |

### 4. Shifts, attendance, leave, reviews (4 tables)
`shift_assignments` (who works which shift on which date; keeps `originalEmployeeId` when duties are handed over), `attendance`, `leave_records`, `performance_reviews`.

### 5. Patients and clinical care (8 tables)
`patients` (hospital number, details, status, archived flag), `medical_history_entries`, `admissions` (one hospital stay), `patient_doctor_assignments` (who was the patient's doctor, from when to when), `vital_signs`, `recovery_logs` (Improving / Stable / Worsening), `nursing_notes`, `medical_reports` (uploaded reports linked to a document).

### 6. Wards and beds (4 tables)
`wards` (ICU, General, Private…), `beds` (status Available / Occupied / Cleaning / Maintenance / Reserved, daily rate), `bed_allocations` (which patient used which bed, from when to when; a transfer closes one row and opens another), `bed_status_log`.

### 7. Appointments (3 tables)
`appointments` (patient, doctor, time, token, status; remembers the **original doctor** if reassigned; links to the appointment it was rescheduled from), `appointment_status_history`, `appointment_reminders`.

### 8. Prescriptions (2 tables)
`prescriptions` (copies the doctor's name and registration number at the time of writing, so it prints correctly after the doctor leaves), `prescription_items` (medicine, dosage, frequency, duration, quantity).

### 9. Pharmacy, suppliers, inventory (10 tables)
`medicines`, `medicine_categories`, **`medicine_batches`** (stock and expiry date live per batch; a medicine's stock is the sum of its batches), `pharmacy_sales` and `pharmacy_sale_items` (what was sold from which batch at which price), `suppliers`, `purchase_orders` and `purchase_order_items`, `inventory_items` (equipment and supplies), **`stock_movements`** (every change in stock with a reason, so any quantity can be explained).

### 10. Laboratory (6 tables)
`lab_test_categories`, `lab_tests`, `lab_orders` (with assigned technician), `lab_order_items` (price copied at ordering time), `lab_samples` (barcode, who collected), `lab_results` (value, flag Normal/Low/High/Critical, entered by, verified by).

### 11. Billing (5 tables)
`invoices`, `invoice_lines` (each line can point to the appointment, lab test, pharmacy sale, bed stay or ambulance trip that created the charge), `payments`, `refunds` (requested → approved → paid), `expenses`.

### 12. Insurance (4 tables)
`insurance_providers`, `patient_insurance` (policy), `insurance_claims`, `insurance_claim_events` (claim history).

### 13. Emergency and ambulance (3 tables)
`emergency_cases` (triage level, assigned doctor, status; a patient may be unidentified at first), `ambulances`, `ambulance_trips` (driver, dispatch, completion, charge).

### 14–16. Discharge, feedback, notifications (5 tables)
`discharge_summaries`, `feedback` (rating 1–5, category, complaint tracking), `notifications`, `notification_recipients` (each person's own read/unread mark), `message_log` (every SMS or email sent or failed).

## Main relationships (simplified)

```mermaid
erDiagram
  ROLE ||--o{ USER_ACCOUNT : "has"
  EMPLOYEE ||--o| USER_ACCOUNT : "may have a login"
  EMPLOYEE ||--o| DOCTOR_PROFILE : "if a doctor"
  EMPLOYEE ||--o| NURSE_PROFILE : "if a nurse"
  EMPLOYEE ||--o{ EMPLOYMENT_HISTORY : "every change"
  EMPLOYEE ||--o{ SHIFT_ASSIGNMENT : "works"
  DEPARTMENT ||--o{ EMPLOYEE : "contains"
  PATIENT ||--o{ APPOINTMENT : "books"
  DOCTOR_PROFILE ||--o{ APPOINTMENT : "attends"
  PATIENT ||--o{ ADMISSION : "has stays"
  ADMISSION ||--o{ BED_ALLOCATION : "beds used"
  BED ||--o{ BED_ALLOCATION : "used by"
  WARD ||--o{ BED : "contains"
  DOCTOR_PROFILE ||--o{ PRESCRIPTION : "writes"
  PRESCRIPTION ||--o{ PRESCRIPTION_ITEM : "lists"
  MEDICINE ||--o{ MEDICINE_BATCH : "stocked as"
  PATIENT ||--o{ INVOICE : "billed"
  INVOICE ||--o{ INVOICE_LINE : "charges"
  INVOICE ||--o{ PAYMENT : "paid by"
  PAYMENT ||--o{ REFUND : "refunded"
  INVOICE ||--o{ INSURANCE_CLAIM : "claimed"
  PATIENT ||--o{ LAB_ORDER : "tests"
  LAB_ORDER ||--o{ LAB_ORDER_ITEM : "includes"
  ADMISSION ||--o| DISCHARGE_SUMMARY : "ends with"
```

## What happens when a doctor resigns (all in one database transaction)

1. `employees.status` → `RESIGNED`; departure date and reason saved (the database refuses RESIGNED without them).
2. A row is added to `employment_history`.
3. `user_accounts.isActive` → false and `tokenVersion` + 1, so their login stops working at once; refresh tokens are revoked.
4. `doctor_profiles.acceptsAppointments` → false; booking code also refuses any doctor who is not ACTIVE.
5. **Nothing is deleted.** Old appointments, prescriptions, admissions and lab orders still point to the doctor.
6. The system lists the doctor's **future appointments** and **open patient assignments**. An authorised person reassigns them; each reassigned appointment keeps `originalDoctorId`, and the old `patient_doctor_assignments` row is closed (end date set) before a new one opens.
7. An audit-log entry is written. If any step fails, none are saved.

A nurse resigning works the same way, plus: future `shift_assignments` are listed for handover (the old nurse stays in `originalEmployeeId`) and her open `nurse_ward_assignments` row is closed.

## Rules in two layers

- **In the Prisma schema:** links, unique fields, delete protection (148 `Restrict` links, only 7 harmless `Cascade` links such as a role's permission list).
- **In SQL added in Stage 3** (`docs/manual-constraints.sql`, not run yet): "only one current bed per patient", "no double-booking a doctor", "stock can't go below zero", "rating 1–5", "RESIGNED needs a departure date", "a doctor profile must belong to a DOCTOR employee", and database triggers that **block deleting** employees, patients, appointments, prescriptions, invoices and payments, and make the audit log append-only.

## Seeding rule (what is allowed to be pre-loaded)

| Allowed as system data | Never pre-loaded in production |
|---|---|
| The 9 roles, 74 permissions and their links | Any doctor, nurse or other employee |
| One hospital-settings row ("Medicare HMS") | Any employee login |
| Number counters | Sample patients, invoices or medicines |

The **first Super Admin** is created once by a command you run yourself. Optional demo data is a separate command, development only, every name prefixed "DEMO –", and it never runs on startup.

## How your requirements map to tables

| Requirement | Tables |
|---|---|
| Manual doctor / nurse registration, unique IDs | `employees`, `doctor_profiles` (unique registration no.), `nurse_profiles`, `user_accounts` |
| 5 employment statuses | `EmploymentStatus` enum on `employees`, `employment_history` |
| Resignation with reason, history kept | `employees.departureDate/Reason`, `employment_history`, Restrict links |
| Reassign appointments / duties | `appointments.originalDoctorId`, `shift_assignments.originalEmployeeId`, `patient_doctor_assignments` |
| Doctor availability | `doctor_schedules`, `doctor_profiles.acceptsAppointments`, `leave_records` |
| Shifts, attendance, leave, performance | `shift_assignments`, `attendance`, `leave_records`, `performance_reviews` |
| Patients, history, admission, discharge | `patients`, `medical_history_entries`, `admissions`, `discharge_summaries` |
| Beds, transfer, cleaning, occupancy | `wards`, `beds`, `bed_allocations`, `bed_status_log` |
| Appointments, calendar, reminders | `appointments`, `appointment_status_history`, `appointment_reminders` |
| Prescriptions, pharmacy link | `prescriptions`, `prescription_items`, `pharmacy_sales`, `pharmacy_sale_items` |
| Pharmacy stock, expiry, low stock | `medicines`, `medicine_batches`, `stock_movements`, settings thresholds |
| Laboratory | `lab_*` tables, `medical_reports` |
| Billing, payments, refunds, expenses | `invoices`, `invoice_lines`, `payments`, `refunds`, `expenses` |
| Insurance | `insurance_*`, `patient_insurance` |
| Emergency, ambulance | `emergency_cases`, `ambulances`, `ambulance_trips` |
| Inventory, suppliers, purchase orders | `inventory_items`, `suppliers`, `purchase_orders`, `purchase_order_items`, `stock_movements` |
| Feedback and complaints | `feedback` |
| Notifications and SMS record | `notifications`, `notification_recipients`, `message_log` |
| Analytics | computed from the tables above (no separate tables needed) |
| 9 roles and permissions | `roles`, `permissions`, `role_permissions` |
| Audit | `audit_logs`, `employment_history`, the various `*_history` tables |
| Vitals and recovery alerts (from v1) | `vital_signs`, `recovery_logs`, `notifications` |
| Reports upload (from v1) | `documents`, `medical_reports` |

## What was and wasn't checked

- **Checked:** the schema passes Prisma's own validator (syntax, every link has both sides, names unique). Permission matrix generated from one source.
- **Not checked yet:** nothing has been run on a real PostgreSQL, so the generated tables, the SQL rules in `manual-constraints.sql` and the migration are untested. That happens in Stage 3 on your machine against a development database. I could not download Prisma's migration engine in my environment.

## Decisions needing your confirmation

1. **ON_LEAVE login:** allowed read-only (my proposal) or blocked completely?
2. **Where report files are stored.** Neon stores only the database. Options: Supabase Storage, Cloudinary, or S3-compatible. Decide before Stage 6.
3. **Pharmacy thresholds:** hospital default 200 / 500 with per-medicine override (as designed).
4. **Doctor logins:** a doctor needs an account to prescribe or see patients, but an employee can exist without one (for example, a visiting consultant). Confirmed as optional.
5. **IDs:** UUIDs internally, with human-readable numbers (MRN-000123, INV-2026-000123) for display.
