-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_patient_documents" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "patientId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "admissionId" TEXT,
    "patientInsuranceId" TEXT,
    "preAuthorizationId" TEXT,
    "claimId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,
    "replacesDocumentId" TEXT,
    "supersededAt" DATETIME,
    "replaceReason" TEXT,
    CONSTRAINT "patient_documents_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_documents_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "insurance_claims" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_documents_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_documents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_documents_patientInsuranceId_fkey" FOREIGN KEY ("patientInsuranceId") REFERENCES "patient_insurance" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_documents_preAuthorizationId_fkey" FOREIGN KEY ("preAuthorizationId") REFERENCES "insurance_preauthorizations" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "patient_documents_replacesDocumentId_fkey" FOREIGN KEY ("replacesDocumentId") REFERENCES "documents" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_patient_documents" ("admissionId", "claimId", "createdAt", "description", "documentId", "id", "patientId", "patientInsuranceId", "preAuthorizationId", "title", "updatedAt") SELECT "admissionId", "claimId", "createdAt", "description", "documentId", "id", "patientId", "patientInsuranceId", "preAuthorizationId", "title", "updatedAt" FROM "patient_documents";
DROP TABLE "patient_documents";
ALTER TABLE "new_patient_documents" RENAME TO "patient_documents";
CREATE UNIQUE INDEX "patient_documents_documentId_key" ON "patient_documents"("documentId");
CREATE INDEX "patient_documents_patientId_createdAt_idx" ON "patient_documents"("patientId", "createdAt");
CREATE INDEX "patient_documents_patientId_supersededAt_idx" ON "patient_documents"("patientId", "supersededAt");
CREATE INDEX "patient_documents_admissionId_idx" ON "patient_documents"("admissionId");
CREATE INDEX "patient_documents_claimId_idx" ON "patient_documents"("claimId");
CREATE INDEX "patient_documents_patientInsuranceId_idx" ON "patient_documents"("patientInsuranceId");
CREATE INDEX "patient_documents_preAuthorizationId_idx" ON "patient_documents"("preAuthorizationId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

