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
    CONSTRAINT "patient_critical_flags_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "user_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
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
    CONSTRAINT "sms_deliveries_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctor_profiles" ("employeeId") ON DELETE RESTRICT ON UPDATE CASCADE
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

