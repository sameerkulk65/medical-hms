# Feature status

An honest map of what exists. Last reviewed with the Phase 1 completion work (branch `chore/phase2-security-fixes`).

## How to read the evidence

| Mark | Meaning |
|---|---|
| **Tests** | Covered by the automated backend tests (`npm test`, 277 tests; three suites use a real temporary SQLite file). These use an in-memory fake database, so they prove routes, permissions and business rules, **not** real PostgreSQL behaviour. |
| **UI (mock)** | The screen was opened in a browser pane against a throw-away mock API that served the built frontend. It shows the screen renders and calls the right endpoints, not that it works against real data. |
| **Neon** | The service layer was run against the real Neon database (through scripts, during earlier phases). Nothing added in Phase 1 or later has been run against Neon: do that after restarting the backend and signing in. |

**Real backend boot (2026-11-29).** The real backend was started against Neon on a spare port (read-only connection warm-up, no writes). `/api/health` listed all 13 modules (including `audit` and `emr`), `?deep=1` reported the database reachable, and every new protected route answered 401 without a token. No sign-in was performed.

**Verified working** here means: tests pass and, where there is a screen, it was checked in the browser against the mock. **Not live-tested** means it has not been run against Neon with a real sign-in. Nothing below is claimed to work beyond its evidence.

## Complete

| Area | What exists | Evidence |
|---|---|---|
| Authentication | Login, JWT access token with rotating refresh cookie, lockout, forced password change, logout, deployment-safe cookies | Tests, Neon (scripted end-to-end, earlier) |
| Registration and password recovery | Self-registration into a restricted role with no permissions, forgot and reset password with single-use hashed links | Tests, Neon (scripted). **Email delivery not verified**: needs SMTP |
| Role-based access | 9 roles, 74 permissions, scopes ALL / ASSIGNED / OWN, enforced on every route | Tests |
| Audit Log viewer | Filters, details, CSV export (audited), read-only, Super Admin and Hospital Admin only | Tests, UI (mock) |
| Session management | List own sessions, end one, end all others, audited | Tests, UI (mock) |
| Staff accounts | Create, activate, deactivate, change role, unlock, reset password with one-time password, end sessions; Super Admin protected; HR read-only | Tests, UI (mock) |
| Nurse and doctor patient scope | Nurse sees patients admitted to currently assigned wards; doctor sees assigned patients; applied to patients, admissions, discharges, documents, lab, pharmacy, dashboard | Tests (with a filter evaluator) |
| Ward assignments | Assign, end (history kept) | Tests, UI (mock) |
| Patients | Register, search, edit, archive, profile with history | Tests, Neon (earlier) |
| Appointments | Booking with conflict checks, status history, doctor availability | Tests, Neon (earlier) |
| Doctors and nurses | Directory, profiles, doctor weekly availability, registration | Tests, UI (mock) |
| Admissions and discharge | Wards, beds, row-locked bed assignment, transfers, discharge summary, printable summary | Tests, Neon (earlier seed) |
| Pharmacy | Medicines, batches, first-expiry-first-out dispensing, prescriptions, stock and expiry alert filters | Tests, Neon (earlier seed) |
| Laboratory | Catalogue, orders, sample collection, results, verification, printable report | Tests, UI (mock) for the report |
| Billing | Invoices, payments, balances, printable invoice and receipt | Tests, UI (mock) for printing |
| Insurance | Providers, policies, staff-recorded eligibility, pre-authorizations, claims, settlements (internal workflow, nothing sent to an insurer) | Tests, Neon (earlier seed) |
| Patient documents | Private storage, content validation, categories, preview, download, history, removal by administrators, access log | Tests |
| Dashboard | Live counts and role-aware widgets: patients, appointments, staff, admissions and bed occupancy, insurance, pharmacy alerts, lab, billing | Tests, UI (mock) |

## Improved in the final Phase 1 work

- **Patient records checklist.** The Documents tab shows ten record types with counts (registration forms, admission forms, discharge summaries, prescriptions, lab reports, medical reports, consent forms, insurance documents, previous medical records, other), filters by type, "Add" shortcuts, and links to the records the system generates itself. Only types the user may see are listed.
- **Printable records.** Patient registration form, prescription, invoice, payment receipt and lab report, plus the existing discharge summary. They use the browser's print dialog ("Save as PDF").
- **Clinical record.** New "Clinical record" tab: vital signs with screening flags, and medical history (conditions, surgeries, allergies, family history, medications, vaccinations). Append-only, scope-checked, audited without the clinical values.
- **Pharmacy** can be filtered by expiring within 60 days and by expired stock.
- **Dashboard** shows admissions, occupancy, insurance and collected-today figures.
- Security fixes found in review: discharge search could replace a doctor's scope; a doctor lost a patient when treatment started; malformed staff ids were not rejected.

## Partially implemented

| Area | Exists | Missing |
|---|---|---|
| Electronic medical records | Demographics, allergies, appointments, vitals, history, lab, prescriptions, admissions, documents, insurance | Doctor visit notes and diagnoses, nursing notes, recovery log, a combined timeline |
| Doctor and nurse management | Directory, registration, availability, logins, ward assignments | Editing staff details, changing employment status, nurse shifts |
| Billing | Invoices, payments, receipts | Refund and expense screens, online payment |
| Laboratory | Everything in the workflow | Reference-range auto-flagging by patient age and sex |
| Pharmacy | Stock, batches, dispensing, alerts as filters and dashboard cards | Suppliers, purchase orders, goods received, an alerts inbox |
| Patient documents | Ten record types; billing receipts are printed, not uploaded | An uploadable "billing receipt" category (needs a database change, see NEXT_PHASE_REQUIREMENTS) |
| PDF generation | Printable sheets saved as PDF from the browser | Server-generated PDF files stored with the patient record |
| Dashboard analytics | Live counts | Trends, charts and exportable reports |
| Backup and recovery | Documented (docs/BACKUP_AND_RECOVERY.md) | Automated backups and a tested restore drill |

## Not implemented

Emergency management, ambulance management, staff attendance, shifts and leave, notifications and reminders, patient feedback, reports and analytics module, patient portal, doctor portal, online appointment booking, online payment, telemedicine, multi-branch support, purchase orders and suppliers.

Several of these already have database tables and permissions defined but no endpoints or screens (emergency, ambulance, shifts, attendance, leave, notifications, feedback, suppliers, purchase orders, nursing notes). See NEXT_PHASE_REQUIREMENTS.md for exactly what each needs.

## Known limits

- Pharmacists and lab technicians limited to "assigned" records see no patients (rule not built). Outpatient access for nurses (explicit assignment) is not built.
- Only doctors and nurses can be registered in the screens, so other staff types cannot get logins yet.
- Uploaded files are not virus-scanned.
- Demo data has no nurse ward assignments, so nurses see no patients until an administrator assigns wards.
