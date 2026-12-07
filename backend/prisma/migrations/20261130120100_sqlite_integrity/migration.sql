-- Medicare HMS V2: SQLite integrity rules.
--
-- The SQLite equivalents of the protections that the PostgreSQL migrations added by hand:
--   1. six partial unique indexes ("only one current ...")
--   2. 29 triggers, standing in for the 23 PostgreSQL triggers (a SQLite trigger fires for ONE kind of
--      change, so a PostgreSQL trigger on "UPDATE OR DELETE" becomes two, and "INSERT OR UPDATE" two):
--        17  delete protection: these records can never be deleted, only archived or changed in status
--         8  append-only logs: 4 tables, each refusing UPDATE and DELETE
--         4  doctor and nurse profiles must belong to an employee of the right type
--   The 24 CHECK constraints are in the baseline migration (SQLite cannot add them afterwards).
--
-- The messages are the same as the PostgreSQL ones, so the application can recognise them.
--
-- Notes for operators:
--   * Triggers fire for INSERT OR REPLACE (a replace deletes the old row) only when the connection has
--     PRAGMA recursive_triggers = ON. The application must set it on every connection.
--   * Dropping or rebuilding a table (Prisma does this for some column changes) drops its triggers and
--     indexes. Re-create them in the same migration. test/sqlite-integrity.test.js fails if a rule is missing.

-- =====================================================================
-- 1. "Only one current ..." rules (partial unique indexes)
-- =====================================================================
CREATE UNIQUE INDEX "uq_bed_one_open_allocation"   ON "bed_allocations" ("bedId")       WHERE "toAt" IS NULL;
CREATE UNIQUE INDEX "uq_admission_one_open_bed"    ON "bed_allocations" ("admissionId") WHERE "toAt" IS NULL;
CREATE UNIQUE INDEX "uq_nurse_one_open_ward"       ON "nurse_ward_assignments" ("nurseId") WHERE "toDate" IS NULL;
CREATE UNIQUE INDEX "uq_admission_one_open_doctor" ON "patient_doctor_assignments" ("admissionId")
  WHERE "toAt" IS NULL AND "admissionId" IS NOT NULL;
-- A doctor cannot be double-booked (cancelled, moved and no-show appointments do not count)
CREATE UNIQUE INDEX "uq_doctor_no_double_booking"  ON "appointments" ("doctorId", "scheduledStart")
  WHERE "status" NOT IN ('CANCELLED', 'RESCHEDULED', 'NO_SHOW');
-- One open admission per patient (ADMITTED or UNDER_TREATMENT)
CREATE UNIQUE INDEX "uq_patient_one_open_admission" ON "admissions" ("patientId") WHERE "status" IN ('ADMITTED', 'UNDER_TREATMENT');


-- =====================================================================
-- 2. Doctor and nurse profiles must belong to an employee of the right type
--    (an unknown employee passes here, exactly as in PostgreSQL; the foreign key refuses it)
-- =====================================================================
CREATE TRIGGER "trg_doctor_profile_type_insert" BEFORE INSERT ON "doctor_profiles" FOR EACH ROW
WHEN (SELECT "type" FROM "employees" WHERE "id" = NEW."employeeId") <> 'DOCTOR'
BEGIN SELECT RAISE(ABORT, 'Employee is not a doctor'); END;
CREATE TRIGGER "trg_doctor_profile_type_update" BEFORE UPDATE ON "doctor_profiles" FOR EACH ROW
WHEN (SELECT "type" FROM "employees" WHERE "id" = NEW."employeeId") <> 'DOCTOR'
BEGIN SELECT RAISE(ABORT, 'Employee is not a doctor'); END;
CREATE TRIGGER "trg_nurse_profile_type_insert" BEFORE INSERT ON "nurse_profiles" FOR EACH ROW
WHEN (SELECT "type" FROM "employees" WHERE "id" = NEW."employeeId") <> 'NURSE'
BEGIN SELECT RAISE(ABORT, 'Employee is not a nurse'); END;
CREATE TRIGGER "trg_nurse_profile_type_update" BEFORE UPDATE ON "nurse_profiles" FOR EACH ROW
WHEN (SELECT "type" FROM "employees" WHERE "id" = NEW."employeeId") <> 'NURSE'
BEGIN SELECT RAISE(ABORT, 'Employee is not a nurse'); END;

-- =====================================================================
-- 3. Last line of defence: these records can never be deleted
-- =====================================================================
CREATE TRIGGER "trg_no_delete_employees" BEFORE DELETE ON "employees" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in employees cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_patients" BEFORE DELETE ON "patients" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in patients cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_users" BEFORE DELETE ON "user_accounts" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in user_accounts cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_appointments" BEFORE DELETE ON "appointments" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in appointments cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_admissions" BEFORE DELETE ON "admissions" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in admissions cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_prescriptions" BEFORE DELETE ON "prescriptions" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in prescriptions cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_invoices" BEFORE DELETE ON "invoices" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in invoices cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_payments" BEFORE DELETE ON "payments" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in payments cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_employment" BEFORE DELETE ON "employment_history" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in employment_history cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_documents" BEFORE DELETE ON "documents" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in documents cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_medical_reports" BEFORE DELETE ON "medical_reports" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in medical_reports cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_patient_documents" BEFORE DELETE ON "patient_documents" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in patient_documents cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_patient_insurance" BEFORE DELETE ON "patient_insurance" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in patient_insurance cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_insurance_claims" BEFORE DELETE ON "insurance_claims" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in insurance_claims cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_preauthorizations" BEFORE DELETE ON "insurance_preauthorizations" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in insurance_preauthorizations cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_verifications" BEFORE DELETE ON "insurance_verifications" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in insurance_verifications cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_settlements" BEFORE DELETE ON "insurance_settlements" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in insurance_settlements cannot be deleted. Archive or change the status instead.'); END;

-- =====================================================================
-- 4. Append-only logs: rows can be added, never edited or deleted
-- =====================================================================
CREATE TRIGGER "trg_audit_no_update" BEFORE UPDATE ON "audit_logs" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The audit_logs table is append-only.'); END;
CREATE TRIGGER "trg_audit_no_delete" BEFORE DELETE ON "audit_logs" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The audit_logs table is append-only.'); END;
CREATE TRIGGER "trg_doc_access_no_update" BEFORE UPDATE ON "document_access_logs" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The document_access_logs table is append-only.'); END;
CREATE TRIGGER "trg_doc_access_no_delete" BEFORE DELETE ON "document_access_logs" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The document_access_logs table is append-only.'); END;
CREATE TRIGGER "trg_claim_events_no_update" BEFORE UPDATE ON "insurance_claim_events" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The insurance_claim_events table is append-only.'); END;
CREATE TRIGGER "trg_claim_events_no_delete" BEFORE DELETE ON "insurance_claim_events" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The insurance_claim_events table is append-only.'); END;
CREATE TRIGGER "trg_preauth_events_no_update" BEFORE UPDATE ON "insurance_preauth_events" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The insurance_preauth_events table is append-only.'); END;
CREATE TRIGGER "trg_preauth_events_no_delete" BEFORE DELETE ON "insurance_preauth_events" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'The insurance_preauth_events table is append-only.'); END;
