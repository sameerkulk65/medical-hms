-- Medicare HMS: migration 4 of 4, patient documents, admission notes and room numbers,
-- insurance policy details, pre-authorizations, eligibility verifications, settlements.
-- ADDITIVE: no table or column is dropped, no row is changed or deleted.
-- Apply ONLY with:  npx prisma migrate deploy   (never migrate dev / reset / db push)

-- CreateEnum
CREATE TYPE "PolicyStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "PreAuthStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'MORE_INFO_REQUIRED');

-- AlterEnum

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

-- AlterTable
ALTER TABLE "admissions" ADD COLUMN     "notes" TEXT;

-- AlterTable
ALTER TABLE "beds" ADD COLUMN     "roomNumber" TEXT;

-- AlterTable
ALTER TABLE "insurance_providers" ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "supportContact" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "patient_insurance" ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "policyholderName" TEXT,
ADD COLUMN     "relationship" TEXT,
ADD COLUMN     "status" "PolicyStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "sumInsured" DECIMAL(12,2),
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "insurance_claims" ADD COLUMN     "amountReceived" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "createdById" UUID,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "preAuthorizationId" UUID,
ADD COLUMN     "settledAt" TIMESTAMP(3),
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "discharge_summaries" ADD COLUMN     "notes" TEXT;

-- CreateTable
CREATE TABLE "patient_documents" (
    "id" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "admissionId" UUID,
    "patientInsuranceId" UUID,
    "preAuthorizationId" UUID,
    "claimId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_verifications" (
    "id" UUID NOT NULL,
    "patientInsuranceId" UUID NOT NULL,
    "isPolicyValid" BOOLEAN NOT NULL,
    "coverageAvailable" BOOLEAN NOT NULL,
    "isEligible" BOOLEAN NOT NULL,
    "notes" TEXT,
    "verifiedById" UUID,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_preauthorizations" (
    "id" UUID NOT NULL,
    "preAuthNumber" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "patientInsuranceId" UUID NOT NULL,
    "admissionId" UUID,
    "requestedTreatment" TEXT NOT NULL,
    "estimatedCost" DECIMAL(12,2) NOT NULL,
    "requestedAmount" DECIMAL(12,2) NOT NULL,
    "approvedAmount" DECIMAL(12,2),
    "status" "PreAuthStatus" NOT NULL DEFAULT 'DRAFT',
    "authorizationReference" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decisionNotes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_preauthorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_preauth_events" (
    "id" UUID NOT NULL,
    "preAuthId" UUID NOT NULL,
    "status" "PreAuthStatus" NOT NULL,
    "note" TEXT,
    "byId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_preauth_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_settlements" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "transactionReference" TEXT NOT NULL,
    "paymentMode" TEXT,
    "details" TEXT,
    "paymentId" UUID,
    "recordedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "patient_documents_documentId_key" ON "patient_documents"("documentId");

-- CreateIndex
CREATE INDEX "patient_documents_patientId_createdAt_idx" ON "patient_documents"("patientId", "createdAt");

-- CreateIndex
CREATE INDEX "patient_documents_admissionId_idx" ON "patient_documents"("admissionId");

-- CreateIndex
CREATE INDEX "patient_documents_claimId_idx" ON "patient_documents"("claimId");

-- CreateIndex
CREATE INDEX "patient_documents_patientInsuranceId_idx" ON "patient_documents"("patientInsuranceId");

-- CreateIndex
CREATE INDEX "patient_documents_preAuthorizationId_idx" ON "patient_documents"("preAuthorizationId");

-- CreateIndex
CREATE INDEX "insurance_verifications_patientInsuranceId_verifiedAt_idx" ON "insurance_verifications"("patientInsuranceId", "verifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_preauthorizations_preAuthNumber_key" ON "insurance_preauthorizations"("preAuthNumber");

-- CreateIndex
CREATE INDEX "insurance_preauthorizations_patientId_idx" ON "insurance_preauthorizations"("patientId");

-- CreateIndex
CREATE INDEX "insurance_preauthorizations_patientInsuranceId_idx" ON "insurance_preauthorizations"("patientInsuranceId");

-- CreateIndex
CREATE INDEX "insurance_preauthorizations_status_idx" ON "insurance_preauthorizations"("status");

-- CreateIndex
CREATE INDEX "insurance_preauth_events_preAuthId_createdAt_idx" ON "insurance_preauth_events"("preAuthId", "createdAt");

-- CreateIndex
CREATE INDEX "insurance_settlements_claimId_idx" ON "insurance_settlements"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_settlements_claimId_transactionReference_key" ON "insurance_settlements"("claimId", "transactionReference");

-- AddForeignKey
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_preAuthorizationId_fkey" FOREIGN KEY ("preAuthorizationId") REFERENCES "insurance_preauthorizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_documents" ADD CONSTRAINT "patient_documents_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_documents" ADD CONSTRAINT "patient_documents_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "insurance_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_documents" ADD CONSTRAINT "patient_documents_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_documents" ADD CONSTRAINT "patient_documents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_documents" ADD CONSTRAINT "patient_documents_patientInsuranceId_fkey" FOREIGN KEY ("patientInsuranceId") REFERENCES "patient_insurance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_documents" ADD CONSTRAINT "patient_documents_preAuthorizationId_fkey" FOREIGN KEY ("preAuthorizationId") REFERENCES "insurance_preauthorizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_verifications" ADD CONSTRAINT "insurance_verifications_patientInsuranceId_fkey" FOREIGN KEY ("patientInsuranceId") REFERENCES "patient_insurance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_verifications" ADD CONSTRAINT "insurance_verifications_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_preauthorizations" ADD CONSTRAINT "insurance_preauthorizations_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_preauthorizations" ADD CONSTRAINT "insurance_preauthorizations_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_preauthorizations" ADD CONSTRAINT "insurance_preauthorizations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_preauthorizations" ADD CONSTRAINT "insurance_preauthorizations_patientInsuranceId_fkey" FOREIGN KEY ("patientInsuranceId") REFERENCES "patient_insurance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_preauth_events" ADD CONSTRAINT "insurance_preauth_events_byId_fkey" FOREIGN KEY ("byId") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_preauth_events" ADD CONSTRAINT "insurance_preauth_events_preAuthId_fkey" FOREIGN KEY ("preAuthId") REFERENCES "insurance_preauthorizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_settlements" ADD CONSTRAINT "insurance_settlements_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "insurance_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_settlements" ADD CONSTRAINT "insurance_settlements_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Safety rules for the new and extended insurance / document tables.
-- They follow the pattern of the existing rules (second migration):
-- history is never deleted, event logs are append-only, amounts cannot be
-- negative, and a patient can have only one open admission.
-- ---------------------------------------------------------------------

-- One open admission per patient (ADMITTED or UNDER_TREATMENT)
CREATE UNIQUE INDEX "uq_patient_one_open_admission" ON "admissions" ("patientId") WHERE "status" IN ('ADMITTED', 'UNDER_TREATMENT');

-- Value checks
ALTER TABLE "insurance_claims" ADD CONSTRAINT "ck_claim_amounts" CHECK (
  "claimedAmount" >= 0 AND "amountReceived" >= 0
  AND ("approvedAmount" IS NULL OR ("approvedAmount" >= 0 AND "approvedAmount" <= "claimedAmount"))
  AND "amountReceived" <= COALESCE("approvedAmount", 0));
ALTER TABLE "insurance_preauthorizations" ADD CONSTRAINT "ck_preauth_amounts" CHECK (
  "estimatedCost" >= 0 AND "requestedAmount" >= 0 AND ("approvedAmount" IS NULL OR "approvedAmount" >= 0));
ALTER TABLE "insurance_settlements" ADD CONSTRAINT "ck_settlement_positive" CHECK ("amount" > 0);
ALTER TABLE "patient_insurance" ADD CONSTRAINT "ck_policy_amounts" CHECK (
  ("sumInsured" IS NULL OR "sumInsured" >= 0) AND ("coverageLimit" IS NULL OR "coverageLimit" >= 0));
ALTER TABLE "patient_insurance" ADD CONSTRAINT "ck_policy_dates" CHECK (
  "validFrom" IS NULL OR "validTo" IS NULL OR "validTo" >= "validFrom");

-- History can never be deleted (forbid_delete and forbid_change come from the second migration)
CREATE TRIGGER "trg_no_delete_patient_documents" BEFORE DELETE ON "patient_documents" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "trg_no_delete_patient_insurance" BEFORE DELETE ON "patient_insurance" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "trg_no_delete_insurance_claims" BEFORE DELETE ON "insurance_claims" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "trg_no_delete_preauthorizations" BEFORE DELETE ON "insurance_preauthorizations" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "trg_no_delete_verifications" BEFORE DELETE ON "insurance_verifications" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "trg_no_delete_settlements" BEFORE DELETE ON "insurance_settlements" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "trg_claim_events_no_change" BEFORE UPDATE OR DELETE ON "insurance_claim_events" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER "trg_preauth_events_no_change" BEFORE UPDATE OR DELETE ON "insurance_preauth_events" FOR EACH ROW EXECUTE FUNCTION forbid_change();
