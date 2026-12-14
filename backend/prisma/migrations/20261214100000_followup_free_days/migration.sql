-- Free follow-up period (in days) after a paid consultation. Existing hospitals start at 30 days.
ALTER TABLE "hospital_settings" ADD COLUMN "followUpFreeDays" INTEGER NOT NULL DEFAULT 30;
