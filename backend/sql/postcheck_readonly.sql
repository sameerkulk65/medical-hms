-- =====================================================================
-- MEDICARE HMS: POST-UPGRADE CHECK after the migration
-- READ-ONLY: contains only SELECT. Changes nothing. Safe to run any number of times.
-- Run AFTER the migration. Every line should say OK or INFO.
-- Verdicts: OK = matches. REVIEW = look at this before continuing. INFO = just for your records.
-- =====================================================================
SELECT n, check_name AS "check", found, expected,
       CASE WHEN expected = 'info' THEN 'INFO' WHEN found = expected THEN 'OK' ELSE 'REVIEW' END AS verdict
FROM (
  SELECT 1 AS n, 'Application tables (expected 73)' AS check_name, (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> '_prisma_migrations')::text AS found, '73' AS expected
  UNION ALL
  SELECT 2 AS n, 'Enum types (expected 54)' AS check_name, (SELECT count(*) FROM pg_type WHERE typtype='e' AND typnamespace='public'::regnamespace)::text AS found, '54' AS expected
  UNION ALL
  SELECT 3 AS n, 'Migration recorded as finished' AS check_name, (SELECT count(*) FROM _prisma_migrations WHERE migration_name='20261125090000_document_storage_security' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)::text AS found, '1' AS expected
  UNION ALL
  SELECT 4 AS n, 'Migrations that started but never finished (expected none)' AS check_name, (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL)::text AS found, '0' AS expected
  UNION ALL
  SELECT 5 AS n, 'Table document_access_logs' AS check_name, (SELECT CASE WHEN to_regclass('public.document_access_logs') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 6 AS n, 'Column documents.storageProvider' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='storageProvider') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 7 AS n, 'Column documents.bucket' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='bucket') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 8 AS n, 'Column documents.category' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='category') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 9 AS n, 'Column documents.status' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='status') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 10 AS n, 'Column documents.removedAt' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='removedAt') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 11 AS n, 'Column documents.removeReason' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='removeReason') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 12 AS n, 'Column prescriptions.pdfDocumentId' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='prescriptions' AND column_name='pdfDocumentId') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 13 AS n, 'Column discharge_summaries.pdfDocumentId' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='discharge_summaries' AND column_name='pdfDocumentId') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 14 AS n, 'Old unique index documents_storageKey_key replaced' AS check_name, (SELECT CASE WHEN to_regclass('public."documents_storageKey_key"') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'absent' AS expected
  UNION ALL
  SELECT 15 AS n, 'Index documents_bucket_storageKey_key' AS check_name, (SELECT CASE WHEN to_regclass('public."documents_bucket_storageKey_key"') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 16 AS n, 'Index documents_category_status_idx' AS check_name, (SELECT CASE WHEN to_regclass('public."documents_category_status_idx"') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 17 AS n, 'Index documents_sha256_idx' AS check_name, (SELECT CASE WHEN to_regclass('public."documents_sha256_idx"') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 18 AS n, 'Index document_access_logs_documentId_createdAt_idx' AS check_name, (SELECT CASE WHEN to_regclass('public."document_access_logs_documentId_createdAt_idx"') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 19 AS n, 'Index document_access_logs_userId_createdAt_idx' AS check_name, (SELECT CASE WHEN to_regclass('public."document_access_logs_userId_createdAt_idx"') IS NOT NULL THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 20 AS n, 'Foreign key hospital_settings_logoDocId_fkey' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname='hospital_settings_logoDocId_fkey') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 21 AS n, 'Foreign key prescriptions_pdfDocumentId_fkey' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname='prescriptions_pdfDocumentId_fkey') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 22 AS n, 'Foreign key discharge_summaries_pdfDocumentId_fkey' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname='discharge_summaries_pdfDocumentId_fkey') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 23 AS n, 'Foreign key document_access_logs_documentId_fkey' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname='document_access_logs_documentId_fkey') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 24 AS n, 'Foreign key document_access_logs_userId_fkey' AS check_name, (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname='document_access_logs_userId_fkey') THEN 'present' ELSE 'absent' END)::text AS found, 'present' AS expected
  UNION ALL
  SELECT 25 AS n, 'Enum DocumentCategory values' AS check_name, (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='DocumentCategory')::text AS found, 'MEDICAL_REPORT,PRESCRIPTION,LAB_DOCUMENT,DISCHARGE_SUMMARY,INSURANCE_DOCUMENT,EMPLOYEE_DOCUMENT,EMPLOYEE_PHOTO,HOSPITAL_ASSET,OTHER' AS expected
  UNION ALL
  SELECT 26 AS n, 'Enum DocumentStatus values' AS check_name, (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='DocumentStatus')::text AS found, 'AVAILABLE,QUARANTINED,REMOVED' AS expected
  UNION ALL
  SELECT 27 AS n, 'Enum DocumentAction values' AS check_name, (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='DocumentAction')::text AS found, 'UPLOAD,VIEW,DOWNLOAD,REPLACE,REMOVE,DENIED' AS expected
  UNION ALL
  SELECT 28 AS n, 'Check constraints named ck_* (expected 18)' AS check_name, (SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace AND conname LIKE 'ck\_%')::text AS found, '18' AS expected
  UNION ALL
  SELECT 29 AS n, 'Partial indexes named uq_* (expected 5)' AS check_name, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname LIKE 'uq\_%')::text AS found, '5' AS expected
  UNION ALL
  SELECT 30 AS n, 'Triggers named trg_* (expected 15)' AS check_name, (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg\_%')::text AS found, '15' AS expected
  UNION ALL
  SELECT 31 AS n, 'Rule functions present (check_profile_type, forbid_change, forbid_delete)' AS check_name, (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('check_profile_type','forbid_change','forbid_delete'))::text AS found, '3' AS expected
  UNION ALL
  SELECT 32 AS n, 'Roles (unchanged, expected 9)' AS check_name, (SELECT count(*) FROM roles)::text AS found, '9' AS expected
  UNION ALL
  SELECT 33 AS n, 'Permissions (74 until the permission upgrade has run, then 77)' AS check_name, (SELECT count(*) FROM permissions)::text AS found, 'info' AS expected
  UNION ALL
  SELECT 34 AS n, 'Role-permission assignments (299 before the permission upgrade, then 308)' AS check_name, (SELECT count(*) FROM role_permissions)::text AS found, 'info' AS expected
  UNION ALL
  SELECT 35 AS n, 'User accounts (must equal the number you wrote down before)' AS check_name, (SELECT count(*) FROM user_accounts)::text AS found, 'info' AS expected
  UNION ALL
  SELECT 36 AS n, 'Documents rows not in a private bucket category (expected 0)' AS check_name, (SELECT count(*) FROM documents d WHERE to_jsonb(d)->>'bucket' IS NULL OR to_jsonb(d)->>'category' IS NULL)::text AS found, '0' AS expected
  UNION ALL
  SELECT 37 AS n, 'Documents held back as QUARANTINED (equals the number of old rows)' AS check_name, (SELECT count(*) FROM documents d WHERE to_jsonb(d)->>'status' = 'QUARANTINED')::text AS found, 'info' AS expected
) c
ORDER BY n;
