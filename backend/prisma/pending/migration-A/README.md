# Migration A (proposed, NOT applied): critical patients and SMS alerts

Nothing in this folder is read by the application or by Prisma. It is a proposal for review.

| File | What it is |
|---|---|
| `migration.sql` | The SQL that would be applied: 2 new tables, 6 indexes, and the hand-written protections |
| `generated.sql` | What Prisma generated from the proposed schema (before the protections were added by hand) |
| `schema.proposed.prisma` | The full proposed `schema.prisma` (current schema + 2 models, 1 enum, 6 back-reference lines) |

## If approved, the steps are

1. Stop the app (`npm run stop`) and take a fresh `npm run db:backup`.
2. Copy `migration.sql` to `prisma/migrations/<timestamp>_critical_flags_sms/` and replace `prisma/schema.prisma` with the proposed one.
3. Add the new protections to `src/config/integrity.js` and to the independent list in `test/sqlite-integrity.test.js`.
4. `npx prisma generate`, then `npm run prisma:deploy` (applies only this migration).
5. `npm run db:check` (must say all clear, 3 migrations, protections present), then the full test suite.
6. Add the new permissions (`critical:*`, `sms:retry`) to the matrix; they reach the real database only through `upgrade-permissions.js --apply`, which you approve separately.

## Rollback

Primary: restore the backup taken in step 1 (docs/BACKUP_AND_RECOVERY.md, "Restore a backup"). Records created after the backup are lost, so this is only for use right after a failed apply.
Alternative (only with your approval): the two tables are new, so removing them loses only what was written to them since: `DROP TABLE sms_deliveries; DROP TABLE patient_critical_flags;` (their indexes and triggers go with them), then delete the `_prisma_migrations` row for this migration.
