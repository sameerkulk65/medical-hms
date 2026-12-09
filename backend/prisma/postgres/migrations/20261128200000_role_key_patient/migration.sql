-- Medicare HMS: migration 5 of 6, restricted role for public self-registration.
-- ADDITIVE: one new enum value. The PATIENT role is created with NO permissions
-- by the application the first time someone registers (see auth.recovery.service.js).
-- Kept in its own migration because PostgreSQL needs a new enum value to be
-- committed before it can be used.

ALTER TYPE "RoleKey" ADD VALUE 'PATIENT';
