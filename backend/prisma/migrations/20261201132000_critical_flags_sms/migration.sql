-- Medicare HMS V2: Migration A (PROPOSED, not applied): critical patients and SMS alerts.
--
-- Adds two new tables and their indexes. No existing table, column, row or trigger is changed or removed.
--   patient_critical_flags  a patient marked Critical during an admission (history is kept; never deleted)
--   sms_deliveries          one SMS to one doctor about one flag, with status, attempts and retry time
--
-- Hand-written protections, in the same style as 20261130120100_sqlite_integrity:
--   uq_critical_one_open          at most one open (unresolved) critical flag per admission
--   ck_critical_resolution        resolved-at and resolved-by are set together or not at all
--   ck_sms_attempts               attempts is between 0 and 20
--   trg_no_delete_critical_flags  critical flags cannot be deleted
--   trg_no_delete_sms             SMS delivery records cannot be deleted
--   trg_critical_no_reopen        a resolved flag can no longer be changed
--   trg_critical_identity         who, which admission and when a flag was marked can never be changed

-- CreateTable
CREATE TABLE "patient_critical_flags" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "patientId" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "assignedDoctorId" TEXT NOT NULL,
    "condition" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'CRITICAL',
    "markedById" TEXT NOT NULL,
    "markedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedById" TEXT,
    "resolvedAt" DATETIME,
    "resolutionNote" TEXT,
    CONSTRAINT "patient_critical_flags_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_critical_flags_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_critical_flags_assignedDoctorId_fkey" FOREIGN KEY ("assignedDoctorId") REFERENCES "doctor_profiles" ("employeeId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_critical_flags_markedById_fkey" FOREIGN KEY ("markedById") REFERENCES "user_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_critical_flags_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "user_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ck_critical_resolution" CHECK (("resolvedAt" IS NULL) = ("resolvedById" IS NULL))
);

-- CreateTable
CREATE TABLE "sms_deliveries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "criticalFlagId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "toMasked" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" DATETIME,
    "lastError" TEXT,
    "providerMessageId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME,
    "deliveredAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "sms_deliveries_criticalFlagId_fkey" FOREIGN KEY ("criticalFlagId") REFERENCES "patient_critical_flags" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "sms_deliveries_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctor_profiles" ("employeeId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ck_sms_attempts" CHECK ("attempts" >= 0 AND "attempts" <= 20)
);

-- CreateIndex
CREATE INDEX "patient_critical_flags_assignedDoctorId_resolvedAt_idx" ON "patient_critical_flags"("assignedDoctorId", "resolvedAt");

-- CreateIndex
CREATE INDEX "patient_critical_flags_patientId_idx" ON "patient_critical_flags"("patientId");

-- CreateIndex
CREATE INDEX "patient_critical_flags_admissionId_idx" ON "patient_critical_flags"("admissionId");

-- CreateIndex
CREATE UNIQUE INDEX "sms_deliveries_idempotencyKey_key" ON "sms_deliveries"("idempotencyKey");

-- CreateIndex
CREATE INDEX "sms_deliveries_status_nextRetryAt_idx" ON "sms_deliveries"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "sms_deliveries_criticalFlagId_idx" ON "sms_deliveries"("criticalFlagId");

-- Protections
CREATE UNIQUE INDEX "uq_critical_one_open" ON "patient_critical_flags" ("admissionId") WHERE "resolvedAt" IS NULL;

CREATE TRIGGER "trg_no_delete_critical_flags" BEFORE DELETE ON "patient_critical_flags" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in patient_critical_flags cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_no_delete_sms" BEFORE DELETE ON "sms_deliveries" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in sms_deliveries cannot be deleted. Archive or change the status instead.'); END;
CREATE TRIGGER "trg_critical_no_reopen" BEFORE UPDATE ON "patient_critical_flags" FOR EACH ROW WHEN OLD."resolvedAt" IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'A resolved critical flag cannot be changed.'); END;
CREATE TRIGGER "trg_critical_identity" BEFORE UPDATE ON "patient_critical_flags" FOR EACH ROW
WHEN OLD."patientId" <> NEW."patientId" OR OLD."admissionId" <> NEW."admissionId" OR OLD."assignedDoctorId" <> NEW."assignedDoctorId" OR OLD."markedById" <> NEW."markedById" OR OLD."markedAt" <> NEW."markedAt"
BEGIN SELECT RAISE(ABORT, 'Who a critical flag is for, and who marked it and when, cannot be changed.'); END;
