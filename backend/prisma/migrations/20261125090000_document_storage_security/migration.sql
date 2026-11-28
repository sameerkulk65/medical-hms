-- =====================================================================
-- Medicare HMS: incremental migration 20261125090000_document_storage_security
-- Upgrades the existing 72-table database (init migration 20261124171339_init)
-- to the 73-table schema. ADDITIVE: no table is dropped or recreated, no row is
-- deleted, users, passwords, roles and permissions are not touched.
-- Review: MIGRATION_REVIEW.md.  Apply ONLY with:  npx prisma migrate deploy
-- (never "migrate dev" or "migrate reset" against this database).
-- The whole file runs in one transaction: it applies completely or not at all.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- PART A: changes that match the updated schema.prisma
-- ---------------------------------------------------------------------

-- CreateEnum (3 new lists of allowed values)
CREATE TYPE "DocumentCategory" AS ENUM ('MEDICAL_REPORT', 'PRESCRIPTION', 'LAB_DOCUMENT', 'DISCHARGE_SUMMARY', 'INSURANCE_DOCUMENT', 'EMPLOYEE_DOCUMENT', 'EMPLOYEE_PHOTO', 'HOSPITAL_ASSET', 'OTHER');
CREATE TYPE "DocumentStatus" AS ENUM ('AVAILABLE', 'QUARANTINED', 'REMOVED');
CREATE TYPE "DocumentAction" AS ENUM ('UPLOAD', 'VIEW', 'DOWNLOAD', 'REPLACE', 'REMOVE', 'DENIED');

-- AlterTable "documents": add the new columns.
-- "bucket" and "category" are required in the new schema, so they are added as
-- optional first, filled in for any rows that already exist, and only then made required.
ALTER TABLE "documents"
  ADD COLUMN "storageProvider" TEXT NOT NULL DEFAULT 'supabase',
  ADD COLUMN "bucket" TEXT,
  ADD COLUMN "category" "DocumentCategory",
  ADD COLUMN "status" "DocumentStatus" NOT NULL DEFAULT 'AVAILABLE',
  ADD COLUMN "removedAt" TIMESTAMP(3),
  ADD COLUMN "removeReason" TEXT;

-- Backfill for rows that already exist (does nothing on an empty table).
-- The category is worked out from what the row is attached to.
UPDATE "documents" d SET "category" = 'EMPLOYEE_PHOTO',    "bucket" = 'employee-files'
  WHERE d."category" IS NULL AND EXISTS (SELECT 1 FROM "employees" e WHERE e."photoDocumentId" = d."id");
UPDATE "documents" d SET "category" = 'EMPLOYEE_DOCUMENT', "bucket" = 'employee-files'
  WHERE d."category" IS NULL AND EXISTS (SELECT 1 FROM "employee_documents" x WHERE x."documentId" = d."id");
UPDATE "documents" d SET "category" = 'HOSPITAL_ASSET',    "bucket" = 'hospital-assets'
  WHERE d."category" IS NULL AND EXISTS (SELECT 1 FROM "hospital_settings" h WHERE h."logoDocId" = d."id");
UPDATE "documents" d SET "category" = 'MEDICAL_REPORT',    "bucket" = 'medical-reports'
  WHERE d."category" IS NULL AND EXISTS (SELECT 1 FROM "medical_reports" r WHERE r."documentId" = d."id");
UPDATE "documents" SET "category" = 'OTHER', "bucket" = 'medical-reports' WHERE "category" IS NULL;

-- Rows that existed before private storage was introduced may not have a file in any
-- bucket yet. They are held back (QUARANTINED) so nobody can open them until someone
-- checks the file exists and sets the status back to AVAILABLE. Rows created from now on are unaffected.
UPDATE "documents"
  SET "status" = 'QUARANTINED',
      "removeReason" = 'Created before private storage was introduced. Check the file exists in the Supabase bucket, then set status to AVAILABLE.';

ALTER TABLE "documents" ALTER COLUMN "bucket" SET NOT NULL, ALTER COLUMN "category" SET NOT NULL;

-- A storage key now only has to be unique inside its own bucket
DROP INDEX "documents_storageKey_key";
CREATE UNIQUE INDEX "documents_bucket_storageKey_key" ON "documents"("bucket", "storageKey");
CREATE INDEX "documents_category_status_idx" ON "documents"("category", "status");
CREATE INDEX "documents_sha256_idx" ON "documents"("sha256");

-- AlterTable: PDF links on prescriptions and discharge summaries (optional columns, so existing rows are untouched)
ALTER TABLE "prescriptions"       ADD COLUMN "pdfDocumentId" UUID;
ALTER TABLE "discharge_summaries" ADD COLUMN "pdfDocumentId" UUID;

-- CreateTable: who opened which file
CREATE TABLE "document_access_logs" (
  "id" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "userId" UUID,
  "action" "DocumentAction" NOT NULL,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_access_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "document_access_logs_documentId_createdAt_idx" ON "document_access_logs"("documentId", "createdAt");
CREATE INDEX "document_access_logs_userId_createdAt_idx" ON "document_access_logs"("userId", "createdAt");

-- AddForeignKey (all RESTRICT: a document cannot be deleted while anything points to it)
ALTER TABLE "hospital_settings"    ADD CONSTRAINT "hospital_settings_logoDocId_fkey"       FOREIGN KEY ("logoDocId")     REFERENCES "documents"("id")     ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "prescriptions"        ADD CONSTRAINT "prescriptions_pdfDocumentId_fkey"       FOREIGN KEY ("pdfDocumentId") REFERENCES "documents"("id")     ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "discharge_summaries"  ADD CONSTRAINT "discharge_summaries_pdfDocumentId_fkey" FOREIGN KEY ("pdfDocumentId") REFERENCES "documents"("id")     ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_access_logs" ADD CONSTRAINT "document_access_logs_documentId_fkey"  FOREIGN KEY ("documentId")    REFERENCES "documents"("id")     ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_access_logs" ADD CONSTRAINT "document_access_logs_userId_fkey"      FOREIGN KEY ("userId")        REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- PART B: database safety rules (idempotent; identical to docs/manual-constraints.sql)
-- ---------------------------------------------------------------------
-- =====================================================================
-- Medicare HMS: database safety rules that Prisma's schema language cannot express.
-- VERSION 2 (incremental): IDEMPOTENT. Safe to run on a database that
--   (a) already contains the original rules from the first Stage 2 package,
--   (b) contains only some of them, or
--   (c) contains none of them.
-- Running it twice changes nothing the second time. It never drops tables,
-- never deletes rows, and only replaces the three rule functions and the
-- named triggers below.
--
-- This file is embedded verbatim in the migration
--   prisma/migrations/20261125090000_document_storage_security/migration.sql
-- and contains no BEGIN/COMMIT of its own (the migration provides the transaction).
-- To run it by hand:  psql -1 -f manual-constraints.sql
--
-- STATUS: tested on a real PostgreSQL engine (PGlite, PostgreSQL 17) in the
-- upgrade verification suite. NOT yet run on your Neon database.
-- =====================================================================

-- ---- helper functions (temporary: they disappear when the connection ends) ----
CREATE OR REPLACE FUNCTION pg_temp.mhms_add_check(p_table text, p_name text, p_expr text) RETURNS void AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = p_name AND conrelid = to_regclass(quote_ident(p_table))) THEN
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', p_table, p_name, p_expr);
  END IF;
END $fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION pg_temp.mhms_set_trigger(p_name text, p_table text, p_when text, p_fn text) RETURNS void AS $fn$
BEGIN
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', p_name, p_table);
  EXECUTE format('CREATE TRIGGER %I %s ON %I FOR EACH ROW EXECUTE FUNCTION %I()', p_name, p_when, p_table, p_fn);
END $fn$ LANGUAGE plpgsql;

-- 1. "Only one current ..." rules (partial unique indexes) -------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_bed_one_open_allocation   ON bed_allocations ("bedId")       WHERE "toAt" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_admission_one_open_bed    ON bed_allocations ("admissionId") WHERE "toAt" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_nurse_one_open_ward       ON nurse_ward_assignments ("nurseId") WHERE "toDate" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_admission_one_open_doctor ON patient_doctor_assignments ("admissionId")
  WHERE "toAt" IS NULL AND "admissionId" IS NOT NULL;
-- A doctor cannot be double-booked (cancelled, moved and no-show appointments do not count)
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_no_double_booking  ON appointments ("doctorId", "scheduledStart")
  WHERE status NOT IN ('CANCELLED', 'RESCHEDULED', 'NO_SHOW');

-- 2. Value checks ---------------------------------------------------------------
SELECT pg_temp.mhms_add_check('feedback',            'ck_rating_1_5',          $e$rating BETWEEN 1 AND 5$e$);
SELECT pg_temp.mhms_add_check('medicine_batches',    'ck_batch_qty',           $e$quantity >= 0$e$);
SELECT pg_temp.mhms_add_check('inventory_items',     'ck_inventory_qty',       $e$quantity >= 0$e$);
SELECT pg_temp.mhms_add_check('invoices',            'ck_invoice_amounts',     $e$subtotal >= 0 AND discount >= 0 AND tax >= 0 AND total >= 0 AND "amountPaid" >= 0 AND "amountPaid" <= total$e$);
SELECT pg_temp.mhms_add_check('invoice_lines',       'ck_line_amounts',        $e$quantity > 0 AND "unitPrice" >= 0 AND amount >= 0$e$);
SELECT pg_temp.mhms_add_check('payments',            'ck_payment_positive',    $e$amount > 0$e$);
SELECT pg_temp.mhms_add_check('refunds',             'ck_refund_positive',     $e$amount > 0$e$);
SELECT pg_temp.mhms_add_check('prescription_items',  'ck_rx_item_positive',    $e$"durationDays" > 0 AND quantity > 0$e$);
SELECT pg_temp.mhms_add_check('appointments',        'ck_appt_time_order',     $e$"scheduledEnd" > "scheduledStart"$e$);
SELECT pg_temp.mhms_add_check('leave_records',       'ck_leave_dates',         $e$"endDate" >= "startDate"$e$);
SELECT pg_temp.mhms_add_check('doctor_schedules',    'ck_schedule_day',        $e$"dayOfWeek" BETWEEN 0 AND 6$e$);
SELECT pg_temp.mhms_add_check('performance_reviews', 'ck_rating_range',        $e$rating BETWEEN 0 AND 5$e$);
-- A resigned employee must have a departure date and reason, and it cannot be before joining
SELECT pg_temp.mhms_add_check('employees', 'ck_resigned_has_departure',  $e$status <> 'RESIGNED' OR ("departureDate" IS NOT NULL AND "departureReason" IS NOT NULL)$e$);
SELECT pg_temp.mhms_add_check('employees', 'ck_departure_after_joining', $e$"departureDate" IS NULL OR "departureDate" >= "joiningDate"$e$);

-- 3. "Exactly one of these" rules ----------------------------------------------
SELECT pg_temp.mhms_add_check('purchase_order_items', 'ck_po_item_one_target',   $e$("medicineId" IS NOT NULL)::int + ("inventoryItemId" IS NOT NULL)::int = 1$e$);
SELECT pg_temp.mhms_add_check('stock_movements',      'ck_stock_one_target',     $e$("medicineBatchId" IS NOT NULL)::int + ("inventoryItemId" IS NOT NULL)::int = 1$e$);
SELECT pg_temp.mhms_add_check('invoice_lines',        'ck_line_max_one_source',  $e$("appointmentId" IS NOT NULL)::int + ("labOrderItemId" IS NOT NULL)::int + ("pharmacySaleId" IS NOT NULL)::int + ("bedAllocationId" IS NOT NULL)::int + ("ambulanceTripId" IS NOT NULL)::int <= 1$e$);

-- 4. Doctor / nurse profile must belong to an employee of the right type -----------
CREATE OR REPLACE FUNCTION check_profile_type() RETURNS trigger AS $fn$
DECLARE t "EmployeeType";
BEGIN
  SELECT type INTO t FROM employees WHERE id = NEW."employeeId";
  IF TG_TABLE_NAME = 'doctor_profiles' AND t <> 'DOCTOR' THEN RAISE EXCEPTION 'Employee is not a doctor'; END IF;
  IF TG_TABLE_NAME = 'nurse_profiles'  AND t <> 'NURSE'  THEN RAISE EXCEPTION 'Employee is not a nurse';  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;
SELECT pg_temp.mhms_set_trigger('trg_doctor_profile_type', 'doctor_profiles', 'BEFORE INSERT OR UPDATE', 'check_profile_type');
SELECT pg_temp.mhms_set_trigger('trg_nurse_profile_type',  'nurse_profiles',  'BEFORE INSERT OR UPDATE', 'check_profile_type');

-- 5. Last line of defence: history can never be deleted ----------------------------
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger AS $fn$
BEGIN RAISE EXCEPTION 'Records in % cannot be deleted. Archive or change the status instead.', TG_TABLE_NAME; END $fn$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $fn$
BEGIN RAISE EXCEPTION 'The % table is append-only.', TG_TABLE_NAME; END $fn$ LANGUAGE plpgsql;

SELECT pg_temp.mhms_set_trigger('trg_no_delete_employees',       'employees',          'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_patients',        'patients',           'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_users',           'user_accounts',      'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_appointments',    'appointments',       'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_admissions',      'admissions',         'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_prescriptions',   'prescriptions',      'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_invoices',        'invoices',           'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_payments',        'payments',           'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_employment',      'employment_history', 'BEFORE DELETE', 'forbid_delete');
-- The audit log can be added to, but never edited or deleted
SELECT pg_temp.mhms_set_trigger('trg_audit_no_update',           'audit_logs',         'BEFORE UPDATE OR DELETE', 'forbid_change');

-- 6. Documents (private file storage) -----------------------------------------------
SELECT pg_temp.mhms_add_check('documents', 'ck_doc_size', $e$"sizeBytes" > 0 AND "sizeBytes" <= 20971520$e$);  -- 20 MB hard ceiling
SELECT pg_temp.mhms_set_trigger('trg_no_delete_documents',       'documents',            'BEFORE DELETE', 'forbid_delete');
SELECT pg_temp.mhms_set_trigger('trg_no_delete_medical_reports', 'medical_reports',      'BEFORE DELETE', 'forbid_delete');
-- File access history is append-only, like the audit log
SELECT pg_temp.mhms_set_trigger('trg_doc_access_no_change',      'document_access_logs', 'BEFORE UPDATE OR DELETE', 'forbid_change');

COMMIT;
