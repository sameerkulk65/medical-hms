# Medicare HMS – Roles and Permissions (Stage 2 design)

Nine roles. Each role is a row in the `roles` table; each action is a row in `permissions`;
`role_permissions` links them, with a **scope**:

- ● **ALL** – every record in the hospital
- ◐ **ASSIGNED** – only records connected to this person (see "What 'assigned' means")
- ○ **OWN** – only the person's own records (own profile, own leave, own notifications)

The same data is in `backend/prisma/permissions.matrix.json`, which Stage 4 will load.
Permissions are checked **on the backend for every request**. Hiding a button is only decoration.

Role abbreviations: SA Super Admin · HA Hospital Administrator · DOC Doctor · NUR Nurse ·
REC Receptionist · PHA Pharmacist · LAB Lab Technician · ACC Accountant · HR HR Manager

| Permission | What it allows | SA | HA | DOC | NUR | REC | PHA | LAB | ACC | HR |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `patients:read` | View patient records | ● | ● | ◐ | ◐ | ● | ◐ | ◐ | ● |  |
| `patients:create` | Register a patient | ● | ● |  |  | ● |  |  |  |  |
| `patients:update` | Edit patient details | ● | ● | ◐ | ◐ | ● |  |  |  |  |
| `patients:archive` | Archive a patient record | ● | ● |  |  |  |  |  |  |  |
| `medical_history:write` | Add medical history entries | ● |  | ◐ | ◐ |  |  |  |  |  |
| `vitals:record` | Record vital signs | ● |  | ◐ | ◐ |  |  |  |  |  |
| `recovery:record` | Record recovery status (triggers alerts) | ● |  | ◐ | ◐ |  |  |  |  |  |
| `appointments:read` | View appointments and calendar | ● | ● | ◐ | ● | ● |  |  |  |  |
| `appointments:book` | Book appointments | ● | ● |  |  | ● |  |  |  |  |
| `appointments:change` | Reschedule or cancel | ● | ● | ◐ |  | ● |  |  |  |  |
| `appointments:update_status` | Check-in / start / complete | ● | ● | ◐ | ● | ● |  |  |  |  |
| `appointments:reassign` | Move future appointments to another doctor | ● | ● |  |  |  |  |  |  |  |
| `doctors:read` | View doctor directory and schedules | ● | ● | ● | ● | ● | ● | ● | ● | ● |
| `nurses:read` | View nurse directory | ● | ● | ● | ● | ● |  |  |  | ● |
| `staff:read` | View employee records (all) | ● | ● |  |  |  |  |  |  | ● |
| `staff:read_self` | View own employee profile | ● |  | ○ | ○ | ○ | ○ | ○ | ○ | ○ |
| `staff:create` | Register a new employee (doctor, nurse, ...) | ● | ● |  |  |  |  |  |  |  |
| `staff:update` | Edit employee details | ● | ● |  |  |  |  |  |  |  |
| `staff:change_status` | Active / On Leave / Inactive / Resigned / Suspended | ● | ● |  |  |  |  |  |  |  |
| `staff:manage_account` | Create, activate, deactivate or reset an employee login | ● | ● |  |  |  |  |  |  |  |
| `staff:reassign_duties` | Hand over duties of a departing employee | ● | ● |  |  |  |  |  |  |  |
| `hr:attendance_write` | Record attendance | ● | ● |  |  |  |  |  |  | ● |
| `hr:attendance_read` | View attendance | ● | ● | ○ | ○ | ○ | ○ | ○ | ○ | ● |
| `hr:leave_request` | Request leave | ● |  | ○ | ○ | ○ | ○ | ○ | ○ | ○ |
| `hr:leave_approve` | Approve or reject leave | ● | ● |  |  |  |  |  |  | ● |
| `hr:shifts_manage` | Create and change shift rosters | ● | ● |  |  |  |  |  |  | ● |
| `hr:shifts_read` | View shift rosters | ● | ● | ● | ● | ● | ● | ● | ● | ● |
| `hr:performance_manage` | Performance reviews | ● | ● |  |  |  |  |  |  | ● |
| `departments:manage` | Create and edit departments | ● | ● |  |  |  |  |  |  |  |
| `wards:read` | View wards and beds | ● | ● | ● | ● | ● |  |  |  |  |
| `wards:manage` | Create wards, add beds | ● | ● |  |  |  |  |  |  |  |
| `beds:allocate` | Allocate or transfer a bed | ● | ● | ◐ | ● | ● |  |  |  |  |
| `beds:update_status` | Cleaning / maintenance status | ● | ● |  | ● |  |  |  |  |  |
| `admissions:create` | Admit a patient | ● | ● | ◐ |  | ● |  |  |  |  |
| `admissions:read` | View admissions | ● | ● | ◐ | ◐ | ● |  |  | ● |  |
| `discharge:write` | Write discharge summary | ● | ● | ◐ |  |  |  |  |  |  |
| `discharge:read` | View discharge summaries | ● | ● | ◐ | ◐ | ● |  |  | ● |  |
| `prescriptions:read` | View prescriptions | ● | ● | ◐ | ◐ |  | ● |  |  |  |
| `prescriptions:write` | Write prescriptions (as the prescriber) | ● |  | ○ |  |  |  |  |  |  |
| `prescriptions:print` | Print prescriptions | ● | ● | ◐ | ◐ | ● | ● |  |  |  |
| `pharmacy:read` | View medicines and stock | ● | ● | ● | ● |  | ● |  | ● |  |
| `pharmacy:manage` | Add / edit medicines, batches, adjust stock | ● | ● |  |  |  | ● |  |  |  |
| `pharmacy:dispense` | Dispense and sell medicines | ● |  |  |  |  | ● |  |  |  |
| `inventory:read` | View hospital inventory | ● | ● |  | ● |  | ● | ● | ● |  |
| `inventory:manage` | Manage equipment and supplies | ● | ● |  |  |  | ● |  |  |  |
| `purchasing:manage` | Suppliers and purchase orders | ● | ● |  |  |  | ● |  | ● |  |
| `lab:read` | View lab orders and results | ● | ● | ◐ | ◐ |  |  | ● |  |  |
| `lab:order` | Order lab tests | ● | ● | ◐ |  |  |  |  |  |  |
| `lab:process` | Collect samples and enter results | ● |  |  |  |  |  | ● |  |  |
| `lab:verify` | Verify and release results | ● |  |  |  |  |  | ● |  |  |
| `reports:read` | View / download patient reports | ● | ● | ◐ | ◐ |  |  | ◐ |  |  |
| `reports:upload` | Upload patient reports | ● | ● | ◐ | ◐ | ● |  | ● |  |  |
| `billing:read` | View invoices and payments | ● | ● |  |  | ● |  |  | ● |  |
| `billing:create` | Create / issue invoices | ● | ● |  |  | ● |  |  | ● |  |
| `billing:payment` | Take payments | ● | ● |  |  | ● |  |  | ● |  |
| `billing:refund_request` | Request a refund | ● |  |  |  | ● |  |  | ● |  |
| `billing:refund_approve` | Approve a refund (not the requester) | ● | ● |  |  |  |  |  | ● |  |
| `insurance:read` | View insurance and claims | ● | ● |  |  | ● |  |  | ● |  |
| `insurance:manage` | Providers, policies, claims | ● | ● |  |  |  |  |  | ● |  |
| `emergency:read` | View emergency cases | ● | ● | ● | ● | ● |  |  |  |  |
| `emergency:manage` | Register and update emergency cases | ● | ● | ● | ● | ● |  |  |  |  |
| `ambulance:read` | View ambulances and trips | ● | ● | ● | ● | ● |  |  |  |  |
| `ambulance:manage` | Dispatch and manage ambulances | ● | ● |  |  | ● |  |  |  |  |
| `feedback:create` | Record patient feedback | ● | ● |  |  | ● |  |  |  |  |
| `feedback:manage` | View and resolve feedback / complaints | ● | ● |  |  |  |  |  |  |  |
| `notifications:read` | View own notifications | ● | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ |
| `analytics:clinical` | Clinical analytics | ● | ● | ○ |  |  |  |  |  |  |
| `analytics:financial` | Revenue and expense analytics | ● | ● |  |  |  |  |  | ● |  |
| `analytics:hr` | Staff analytics | ● | ● |  |  |  |  |  |  | ● |
| `exports:data` | CSV / PDF exports (limited to modules the role can read) | ● | ● |  |  |  | ● | ● | ● | ● |
| `audit:read` | View audit log | ● | ● |  |  |  |  |  |  |  |
| `settings:hospital` | Hospital profile and settings | ● | ● |  |  |  |  |  |  |  |
| `settings:system` | System settings, security policy | ● |  |  |  |  |  |  |  |  |
| `roles:manage` | Change role permissions, create admin accounts | ● |  |  |  |  |  |  |  |  |

Super Admin holds every permission. Two are Super Admin only: `settings:system` and `roles:manage`.

## What "assigned" means

| Role | A patient is "assigned" when… |
|---|---|
| Doctor | they are the patient's current doctor (open row in `patient_doctor_assignments`), have an appointment with them, or are the admitting doctor of an open admission |
| Nurse | the patient is currently admitted (admitted or under treatment, with an open bed) in a ward where the nurse has a current ward assignment. Outpatients, discharged patients and patients in other wards are not visible. Shifts are not used yet |
| Pharmacist | the patient has a prescription not yet fully dispensed |
| Lab Technician | the patient has a lab order assigned to them or waiting in the lab |

## Staff registration rules (backend-enforced)

1. There is **no public sign-up**. Doctors and nurses cannot register themselves.
2. Only HA or SA can create employees (`staff:create`). HR Manager has read-only access to staff information.
3. An employee gets a login only through `staff:manage_account`, by HA or SA. The backend also checks the role itself, so a database that still gives HR these permissions does not let HR change staff records or accounts. The login is created with a one-time temporary password, shown once, and the user must change it at first sign-in.
4. Only the Super Admin can create or change **Hospital Administrator** accounts. **Super Admin** accounts cannot be changed through the application at all (so the last active Super Admin cannot be removed); use the `reset-admin-password` script on the server.
5. A user cannot change their own role or status.
6. A refund must be approved by someone other than the person who requested it.

## What each employment status allows

| Status | Can sign in | New appointments | New shifts | Notes |
|---|:-:|:-:|:-:|---|
| ACTIVE | yes | yes | yes | normal |
| ON_LEAVE | yes (read-only, so they can see their schedule and request leave) *– to confirm* | no | no | temporary |
| INACTIVE | no | no | no | not currently available |
| SUSPENDED | no | no | no | duties restricted; open items flagged for reassignment |
| RESIGNED | no, access revoked | no | no | departure date and reason are required; history stays |

Changing to any status that blocks sign-in also increases `tokenVersion`, so tokens already issued stop working immediately.

Allowed changes: ACTIVE ⇄ ON_LEAVE, ACTIVE ⇄ INACTIVE, ACTIVE ⇄ SUSPENDED, and any status → RESIGNED.
A RESIGNED employee can return only through an explicit **REHIRED** event by HA or SA, with a reason, so the history shows it.
