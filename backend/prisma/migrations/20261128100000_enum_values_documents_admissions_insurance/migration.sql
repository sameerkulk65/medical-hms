-- Medicare HMS: migration 3 of 4, new enum values (additive).
-- Kept in its own migration because PostgreSQL requires new enum values to be
-- committed before another statement may use them.
-- Adds: DocumentCategory (8 values), AdmissionStatus.UNDER_TREATMENT, ClaimStatus (2 values).

ALTER TYPE "AdmissionStatus" ADD VALUE 'UNDER_TREATMENT';
ALTER TYPE "ClaimStatus" ADD VALUE 'READY_FOR_SUBMISSION';
ALTER TYPE "ClaimStatus" ADD VALUE 'QUERY_RAISED';
ALTER TYPE "DocumentCategory" ADD VALUE 'PATIENT_ID';
ALTER TYPE "DocumentCategory" ADD VALUE 'ADMISSION_FORM';
ALTER TYPE "DocumentCategory" ADD VALUE 'ADMISSION_CARD';
ALTER TYPE "DocumentCategory" ADD VALUE 'DISCHARGE_CARD';
ALTER TYPE "DocumentCategory" ADD VALUE 'SCANNED_RECORD';
ALTER TYPE "DocumentCategory" ADD VALUE 'INSURANCE_APPROVAL';
ALTER TYPE "DocumentCategory" ADD VALUE 'INSURANCE_CLAIM';
ALTER TYPE "DocumentCategory" ADD VALUE 'CONSENT_FORM';
