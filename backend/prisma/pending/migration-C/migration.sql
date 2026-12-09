-- Medicare HMS V2: Migration C (PROPOSED, not applied): document replacement with version history.
--
-- Adds four columns to patient_documents and nothing else. No row is rewritten and no table is rebuilt.
-- (Prisma's own generated SQL, kept in generated-by-prisma.sql for comparison, would DROP and re-create the table,
--  which would also drop its delete-protection trigger. These ALTER TABLE statements avoid that.)
--
--   version              1 for every existing and every new document; a replacement is the previous version + 1
--   replacesDocumentId   the document this one replaces (NULL for an original)
--   supersededAt         set on the OLD version when a newer one is uploaded; the old file stays stored and readable
--   replaceReason        why it was replaced
--
-- Protections, in the style of 20261130120100_sqlite_integrity:
--   ck_doc_version                one version number is never below 1
--   uq_document_one_successor     a document can be replaced only once (no forked histories, safe under double clicks)
--   trg_docversion_identity       patient, document, version and what it replaces can never be changed after the row exists
--   trg_docversion_no_unsupersede an old version can never be made "current" again, or have its supersede time changed

ALTER TABLE "patient_documents" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1 CONSTRAINT "ck_doc_version" CHECK ("version" >= 1);
ALTER TABLE "patient_documents" ADD COLUMN "replacesDocumentId" TEXT REFERENCES "documents" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "patient_documents" ADD COLUMN "supersededAt" DATETIME;
ALTER TABLE "patient_documents" ADD COLUMN "replaceReason" TEXT;

CREATE INDEX "patient_documents_patientId_supersededAt_idx" ON "patient_documents"("patientId", "supersededAt");
CREATE UNIQUE INDEX "uq_document_one_successor" ON "patient_documents" ("replacesDocumentId") WHERE "replacesDocumentId" IS NOT NULL;

CREATE TRIGGER "trg_docversion_identity" BEFORE UPDATE ON "patient_documents" FOR EACH ROW
WHEN OLD."patientId" <> NEW."patientId" OR OLD."documentId" <> NEW."documentId" OR OLD."version" <> NEW."version"
  OR IFNULL(OLD."replacesDocumentId", '') <> IFNULL(NEW."replacesDocumentId", '')
BEGIN SELECT RAISE(ABORT, 'Which patient, file and version a document record belongs to cannot be changed.'); END;
CREATE TRIGGER "trg_docversion_no_unsupersede" BEFORE UPDATE ON "patient_documents" FOR EACH ROW
WHEN OLD."supersededAt" IS NOT NULL AND (NEW."supersededAt" IS NULL OR NEW."supersededAt" <> OLD."supersededAt")
BEGIN SELECT RAISE(ABORT, 'A replaced document version cannot be made current again.'); END;
