-- Add bundle / pack size metadata for medicines (strips of 10/15/30 tablets, boxes/bundles of syrup bottles, etc.)
ALTER TABLE "medicines" ADD COLUMN "packSize" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "medicines" ADD COLUMN "packUnit" TEXT NOT NULL DEFAULT 'Unit';
