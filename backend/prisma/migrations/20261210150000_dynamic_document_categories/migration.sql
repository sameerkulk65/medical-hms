-- Dynamic patient document categories (add/remove/restore categories without losing existing files).
-- Uses ALTER TABLE on patient_documents so delete-protection and version triggers remain intact.

CREATE TABLE "patient_document_categories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "baseCategory" TEXT NOT NULL DEFAULT 'OTHER',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isBuiltIn" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "patient_document_categories_key_key" ON "patient_document_categories"("key");
CREATE INDEX "patient_document_categories_isActive_sortOrder_idx" ON "patient_document_categories"("isActive", "sortOrder");

ALTER TABLE "patient_documents" ADD COLUMN "customCategoryKey" TEXT;
CREATE INDEX "patient_documents_customCategoryKey_idx" ON "patient_documents"("customCategoryKey");
