-- Medicare HMS V2: Critical patient WhatsApp notifications (Meta WhatsApp Cloud API).
--
-- Replaces SMS delivery tracking in the application with whatsapp_deliveries while leaving legacy
-- sms_deliveries history and its delete-protection rules untouched.
--
-- Hand-written protections, in the same style as 20261201132000_critical_flags_sms:
--   ck_whatsapp_attempts          attempts is between 0 and 20
--   trg_no_delete_whatsapp        WhatsApp delivery records cannot be deleted

-- CreateTable
CREATE TABLE "whatsapp_deliveries" (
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
    CONSTRAINT "whatsapp_deliveries_criticalFlagId_fkey" FOREIGN KEY ("criticalFlagId") REFERENCES "patient_critical_flags" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "whatsapp_deliveries_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctor_profiles" ("employeeId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ck_whatsapp_attempts" CHECK ("attempts" >= 0 AND "attempts" <= 20)
);

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_deliveries_idempotencyKey_key" ON "whatsapp_deliveries"("idempotencyKey");

-- CreateIndex
CREATE INDEX "whatsapp_deliveries_status_nextRetryAt_idx" ON "whatsapp_deliveries"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "whatsapp_deliveries_criticalFlagId_idx" ON "whatsapp_deliveries"("criticalFlagId");

-- Protections
CREATE TRIGGER "trg_no_delete_whatsapp" BEFORE DELETE ON "whatsapp_deliveries" FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'Records in whatsapp_deliveries cannot be deleted. Archive or change the status instead.'); END;
