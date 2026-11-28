-- =====================================================================
-- MEDICARE HMS: PRE-FLIGHT CHECK before upgrading to the 73-table schema
-- READ-ONLY: contains only SELECT. Changes nothing. Safe to run any number of times.
-- Run BEFORE the migration. Every line should say OK or INFO. Anything saying REVIEW: stop and send it to me.
-- Verdicts: OK = matches. REVIEW = look at this before continuing. INFO = just for your records.
-- =====================================================================
SELECT n, check_name AS "check", found, expected,
       CASE WHEN expected = 'info' THEN 'INFO' WHEN found = expected THEN 'OK' ELSE 'REVIEW' END AS verdict
FROM (
  SELECT 1 AS n, 'Application tables (expected 72 before the upgrade)' AS check_name, (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> '_prisma_migrations')::text AS found, '72' AS expected
  UNION ALL
  SELECT 2 AS n, 'Enum types (expected 51 before the upgrade)' AS check_name, (SELECT count(*) FROM pg_type WHERE typtype='e' AND typnamespace='public'::regnamespace)::text AS found, '51' AS expected
  UNION ALL
  SELECT 3 AS n, 'Table document_access_logs (must not exist yet)' AS check_name, (SELECT CASE WHEN to_regclass('public.document_access_logs') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'absent' AS expected
  UNION ALL
  SELECT 4 AS n, 'Column documents.bucket (must not exist yet)' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='bucket') THEN 'present' ELSE 'absent' END)::text AS found, 'absent' AS expected
  UNION ALL
  SELECT 5 AS n, 'Last applied migration' AS check_name, (SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at DESC, started_at DESC LIMIT 1)::text AS found, '20261124171339_init' AS expected
  UNION ALL
  SELECT 6 AS n, 'Migrations that started but never finished (expected none)' AS check_name, (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL)::text AS found, '0' AS expected
  UNION ALL
  SELECT 7 AS n, 'Roles (expected 9)' AS check_name, (SELECT count(*) FROM roles)::text AS found, '9' AS expected
  UNION ALL
  SELECT 8 AS n, 'Permissions (expected 74 before the permission upgrade)' AS check_name, (SELECT count(*) FROM permissions)::text AS found, '74' AS expected
  UNION ALL
  SELECT 9 AS n, 'Role-permission assignments (expected 299 before)' AS check_name, (SELECT count(*) FROM role_permissions)::text AS found, '299' AS expected
  UNION ALL
  SELECT 10 AS n, 'User accounts (write this number down)' AS check_name, (SELECT count(*) FROM user_accounts)::text AS found, 'info' AS expected
  UNION ALL
  SELECT 11 AS n, 'Super Admin accounts (expected at least 1)' AS check_name, (SELECT CASE WHEN count(*)>=1 THEN 'at least 1' ELSE '0' END FROM user_accounts u JOIN roles r ON r.id=u."roleId" WHERE r.key='SUPER_ADMIN')::text AS found, 'at least 1' AS expected
  UNION ALL
  SELECT 12 AS n, 'Existing documents rows (they will be sorted into buckets and set to QUARANTINED)' AS check_name, (SELECT count(*) FROM documents)::text AS found, 'info' AS expected
  UNION ALL
  SELECT 13 AS n, 'Hospital logo pointing at a document that does not exist (expected 0, else the migration stops)' AS check_name, (SELECT count(*) FROM hospital_settings h WHERE h."logoDocId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=h."logoDocId"))::text AS found, '0' AS expected
  UNION ALL
  SELECT 14 AS n, 'Safety rules already present: check constraints named ck_*' AS check_name, (SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace AND conname LIKE 'ck\_%')::text AS found, 'info' AS expected
  UNION ALL
  SELECT 15 AS n, 'Safety rules already present: partial indexes named uq_*' AS check_name, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname LIKE 'uq\_%')::text AS found, 'info' AS expected
  UNION ALL
  SELECT 16 AS n, 'Safety rules already present: triggers named trg_*' AS check_name, (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg\_%')::text AS found, 'info' AS expected
  UNION ALL
  SELECT 17 AS n, 'Rows that would break a new rule: Employees marked RESIGNED without departure date and reason' AS check_name, (SELECT count(*) FROM employees WHERE status='RESIGNED' AND ("departureDate" IS NULL OR "departureReason" IS NULL))::text AS found, '0' AS expected
  UNION ALL
  SELECT 18 AS n, 'Rows that would break a new rule: Employees whose departure date is before joining date' AS check_name, (SELECT count(*) FROM employees WHERE "departureDate" < "joiningDate")::text AS found, '0' AS expected
  UNION ALL
  SELECT 19 AS n, 'Rows that would break a new rule: Doctors double-booked at the same start time (active bookings)' AS check_name, (SELECT count(*) FROM (SELECT 1 FROM appointments WHERE status NOT IN ('CANCELLED','RESCHEDULED','NO_SHOW') GROUP BY "doctorId","scheduledStart" HAVING count(*)>1) x)::text AS found, '0' AS expected
  UNION ALL
  SELECT 20 AS n, 'Rows that would break a new rule: Beds with more than one current allocation' AS check_name, (SELECT count(*) FROM (SELECT 1 FROM bed_allocations WHERE "toAt" IS NULL GROUP BY "bedId" HAVING count(*)>1) x)::text AS found, '0' AS expected
  UNION ALL
  SELECT 21 AS n, 'Rows that would break a new rule: Admissions with more than one current bed' AS check_name, (SELECT count(*) FROM (SELECT 1 FROM bed_allocations WHERE "toAt" IS NULL GROUP BY "admissionId" HAVING count(*)>1) x)::text AS found, '0' AS expected
  UNION ALL
  SELECT 22 AS n, 'Rows that would break a new rule: Nurses with more than one current ward' AS check_name, (SELECT count(*) FROM (SELECT 1 FROM nurse_ward_assignments WHERE "toDate" IS NULL GROUP BY "nurseId" HAVING count(*)>1) x)::text AS found, '0' AS expected
  UNION ALL
  SELECT 23 AS n, 'Rows that would break a new rule: Admissions with more than one current doctor assignment' AS check_name, (SELECT count(*) FROM (SELECT 1 FROM patient_doctor_assignments WHERE "toAt" IS NULL AND "admissionId" IS NOT NULL GROUP BY "admissionId" HAVING count(*)>1) x)::text AS found, '0' AS expected
  UNION ALL
  SELECT 24 AS n, 'Rows that would break a new rule: Negative stock quantities' AS check_name, (SELECT (SELECT count(*) FROM medicine_batches WHERE quantity<0)+(SELECT count(*) FROM inventory_items WHERE quantity<0))::text AS found, '0' AS expected
  UNION ALL
  SELECT 25 AS n, 'Rows that would break a new rule: Invoices with impossible amounts (negative, or paid more than total)' AS check_name, (SELECT count(*) FROM invoices WHERE NOT (subtotal>=0 AND discount>=0 AND tax>=0 AND total>=0 AND "amountPaid">=0 AND "amountPaid"<=total))::text AS found, '0' AS expected
  UNION ALL
  SELECT 26 AS n, 'Rows that would break a new rule: Invoice lines with impossible values' AS check_name, (SELECT count(*) FROM invoice_lines WHERE NOT (quantity>0 AND "unitPrice">=0 AND amount>=0))::text AS found, '0' AS expected
  UNION ALL
  SELECT 27 AS n, 'Rows that would break a new rule: Payments or refunds that are zero or negative' AS check_name, (SELECT (SELECT count(*) FROM payments WHERE amount<=0)+(SELECT count(*) FROM refunds WHERE amount<=0))::text AS found, '0' AS expected
  UNION ALL
  SELECT 28 AS n, 'Rows that would break a new rule: Prescription items with zero or negative duration or quantity' AS check_name, (SELECT count(*) FROM prescription_items WHERE NOT ("durationDays">0 AND quantity>0))::text AS found, '0' AS expected
  UNION ALL
  SELECT 29 AS n, 'Rows that would break a new rule: Appointments that end before they start' AS check_name, (SELECT count(*) FROM appointments WHERE "scheduledEnd" <= "scheduledStart")::text AS found, '0' AS expected
  UNION ALL
  SELECT 30 AS n, 'Rows that would break a new rule: Leave records that end before they start' AS check_name, (SELECT count(*) FROM leave_records WHERE "endDate" < "startDate")::text AS found, '0' AS expected
  UNION ALL
  SELECT 31 AS n, 'Rows that would break a new rule: Doctor schedule rows with a day outside 0 to 6' AS check_name, (SELECT count(*) FROM doctor_schedules WHERE "dayOfWeek" NOT BETWEEN 0 AND 6)::text AS found, '0' AS expected
  UNION ALL
  SELECT 32 AS n, 'Rows that would break a new rule: Ratings out of range (feedback 1-5, reviews 0-5)' AS check_name, (SELECT (SELECT count(*) FROM feedback WHERE rating NOT BETWEEN 1 AND 5)+(SELECT count(*) FROM performance_reviews WHERE rating NOT BETWEEN 0 AND 5))::text AS found, '0' AS expected
  UNION ALL
  SELECT 33 AS n, 'Rows that would break a new rule: Purchase-order lines that are neither or both medicine and inventory item' AS check_name, (SELECT count(*) FROM purchase_order_items WHERE ("medicineId" IS NOT NULL)::int+("inventoryItemId" IS NOT NULL)::int <> 1)::text AS found, '0' AS expected
  UNION ALL
  SELECT 34 AS n, 'Rows that would break a new rule: Stock movements that are neither or both batch and inventory item' AS check_name, (SELECT count(*) FROM stock_movements WHERE ("medicineBatchId" IS NOT NULL)::int+("inventoryItemId" IS NOT NULL)::int <> 1)::text AS found, '0' AS expected
  UNION ALL
  SELECT 35 AS n, 'Rows that would break a new rule: Invoice lines pointing at more than one source' AS check_name, (SELECT count(*) FROM invoice_lines WHERE ("appointmentId" IS NOT NULL)::int+("labOrderItemId" IS NOT NULL)::int+("pharmacySaleId" IS NOT NULL)::int+("bedAllocationId" IS NOT NULL)::int+("ambulanceTripId" IS NOT NULL)::int > 1)::text AS found, '0' AS expected
  UNION ALL
  SELECT 36 AS n, 'Rows that would break a new rule: Doctor profiles whose employee is not a DOCTOR' AS check_name, (SELECT count(*) FROM doctor_profiles p JOIN employees e ON e.id=p."employeeId" WHERE e.type<>'DOCTOR')::text AS found, '0' AS expected
  UNION ALL
  SELECT 37 AS n, 'Rows that would break a new rule: Nurse profiles whose employee is not a NURSE' AS check_name, (SELECT count(*) FROM nurse_profiles p JOIN employees e ON e.id=p."employeeId" WHERE e.type<>'NURSE')::text AS found, '0' AS expected
  UNION ALL
  SELECT 38 AS n, 'Rows that would break a new rule: Documents with a size outside 1 byte to 20 MB' AS check_name, (SELECT count(*) FROM documents WHERE "sizeBytes" <= 0 OR "sizeBytes" > 20971520)::text AS found, '0' AS expected
) c
ORDER BY n;
