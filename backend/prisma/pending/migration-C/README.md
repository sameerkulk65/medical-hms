# Migration C (proposed, NOT applied): document replacement with version history

Not read by the application or Prisma. Files: `migration.sql` (hand-written ALTER TABLE statements, 4 columns, 1 index,
1 partial unique index, 1 CHECK, 2 triggers), `schema.proposed.prisma` (current schema + 4 fields + 1 relation),
`generated-by-prisma.sql` (what Prisma would generate: it re-creates the table, which would drop the delete-protection trigger).

Rollback: restore the backup taken just before applying (primary). The new columns hold no data until a document is replaced.
