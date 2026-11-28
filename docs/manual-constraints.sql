-- =====================================================================
-- Medicare HMS: safety rules that Prisma's schema language cannot express.
-- STAGE 2 DESIGN ONLY. NOT EXECUTED. Not yet tested against PostgreSQL.
-- In Stage 3 these will be appended to the first migration file and
-- tested on a real PostgreSQL before you apply anything to Neon.
-- Table and column names match the Prisma schema (quoted camelCase columns).
-- =====================================================================

-- 1. "Only one current ..." rules (partial unique indexes) -------------
CREATE UNIQUE INDEX uq_bed_one_open_allocation        ON bed_allocations ("bedId")       WHERE "toAt" IS NULL;
CREATE UNIQUE INDEX uq_admission_one_open_bed         ON bed_allocations ("admissionId") WHERE "toAt" IS NULL;
CREATE UNIQUE INDEX uq_nurse_one_open_ward            ON nurse_ward_assignments ("nurseId") WHERE "toDate" IS NULL;
CREATE UNIQUE INDEX uq_admission_one_open_doctor      ON patient_doctor_assignments ("admissionId")
  WHERE "toAt" IS NULL AND "admissionId" IS NOT NULL;

-- Prevent double-booking a doctor at the same time (cancelled/moved ones don't count)
CREATE UNIQUE INDEX uq_doctor_no_double_booking ON appointments ("doctorId", "scheduledStart")
  WHERE status NOT IN ('CANCELLED', 'RESCHEDULED', 'NO_SHOW');

-- 2. Value checks ------------------------------------------------------
ALTER TABLE feedback            ADD CONSTRAINT ck_rating_1_5        CHECK (rating BETWEEN 1 AND 5);
ALTER TABLE medicine_batches    ADD CONSTRAINT ck_batch_qty         CHECK (quantity >= 0);
ALTER TABLE inventory_items     ADD CONSTRAINT ck_inventory_qty     CHECK (quantity >= 0);
ALTER TABLE invoices            ADD CONSTRAINT ck_invoice_amounts   CHECK (subtotal >= 0 AND discount >= 0 AND tax >= 0 AND total >= 0 AND "amountPaid" >= 0 AND "amountPaid" <= total);
ALTER TABLE invoice_lines       ADD CONSTRAINT ck_line_amounts      CHECK (quantity > 0 AND "unitPrice" >= 0 AND amount >= 0);
ALTER TABLE payments            ADD CONSTRAINT ck_payment_positive  CHECK (amount > 0);
ALTER TABLE refunds             ADD CONSTRAINT ck_refund_positive   CHECK (amount > 0);
ALTER TABLE prescription_items  ADD CONSTRAINT ck_rx_item_positive  CHECK ("durationDays" > 0 AND quantity > 0);
ALTER TABLE appointments        ADD CONSTRAINT ck_appt_time_order   CHECK ("scheduledEnd" > "scheduledStart");
ALTER TABLE leave_records       ADD CONSTRAINT ck_leave_dates       CHECK ("endDate" >= "startDate");
ALTER TABLE doctor_schedules    ADD CONSTRAINT ck_schedule_day      CHECK ("dayOfWeek" BETWEEN 0 AND 6);
ALTER TABLE performance_reviews ADD CONSTRAINT ck_rating_range      CHECK (rating BETWEEN 0 AND 5);

-- A resigned employee must have a departure date, and it cannot be before joining
ALTER TABLE employees ADD CONSTRAINT ck_resigned_has_departure
  CHECK (status <> 'RESIGNED' OR ("departureDate" IS NOT NULL AND "departureReason" IS NOT NULL));
ALTER TABLE employees ADD CONSTRAINT ck_departure_after_joining
  CHECK ("departureDate" IS NULL OR "departureDate" >= "joiningDate");

-- 3. "Exactly one of these" rules ---------------------------------------
ALTER TABLE purchase_order_items ADD CONSTRAINT ck_po_item_one_target
  CHECK (("medicineId" IS NOT NULL)::int + ("inventoryItemId" IS NOT NULL)::int = 1);
ALTER TABLE stock_movements ADD CONSTRAINT ck_stock_one_target
  CHECK (("medicineBatchId" IS NOT NULL)::int + ("inventoryItemId" IS NOT NULL)::int = 1);
ALTER TABLE invoice_lines ADD CONSTRAINT ck_line_max_one_source
  CHECK (("appointmentId" IS NOT NULL)::int + ("labOrderItemId" IS NOT NULL)::int + ("pharmacySaleId" IS NOT NULL)::int
       + ("bedAllocationId" IS NOT NULL)::int + ("ambulanceTripId" IS NOT NULL)::int <= 1);

-- 4. Doctor / nurse profile must belong to an employee of the right type --
CREATE FUNCTION check_profile_type() RETURNS trigger AS $$
DECLARE t "EmployeeType";
BEGIN
  SELECT type INTO t FROM employees WHERE id = NEW."employeeId";
  IF TG_TABLE_NAME = 'doctor_profiles' AND t <> 'DOCTOR' THEN RAISE EXCEPTION 'Employee is not a doctor'; END IF;
  IF TG_TABLE_NAME = 'nurse_profiles'  AND t <> 'NURSE'  THEN RAISE EXCEPTION 'Employee is not a nurse';  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_doctor_profile_type BEFORE INSERT OR UPDATE ON doctor_profiles FOR EACH ROW EXECUTE FUNCTION check_profile_type();
CREATE TRIGGER trg_nurse_profile_type  BEFORE INSERT OR UPDATE ON nurse_profiles  FOR EACH ROW EXECUTE FUNCTION check_profile_type();

-- 5. Last line of defence: history can never be deleted -------------------
-- Even a bug in the application cannot remove these records.
CREATE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'Records in % cannot be deleted. Archive or change the status instead.', TG_TABLE_NAME; END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_no_delete_employees      BEFORE DELETE ON employees        FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_patients       BEFORE DELETE ON patients         FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_users          BEFORE DELETE ON user_accounts    FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_appointments   BEFORE DELETE ON appointments     FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_admissions     BEFORE DELETE ON admissions       FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_prescriptions  BEFORE DELETE ON prescriptions    FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_invoices       BEFORE DELETE ON invoices         FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_payments       BEFORE DELETE ON payments         FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_no_delete_employment     BEFORE DELETE ON employment_history FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- The audit log can be added to, but never edited or deleted
CREATE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'The audit log is append-only.'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_change();
