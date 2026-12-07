# PostgreSQL (Neon) archive

This folder keeps the PostgreSQL version of the database definition so the project can always go back to Neon.

| File | What it is |
|---|---|
| `schema.prisma` | The PostgreSQL Prisma schema exactly as it was when the SQLite work began (commit `c747682`) |
| `migrations/` | The six PostgreSQL migrations that built the Neon database, unchanged (moved with `git mv`, history kept) |

**Nothing here is used by the application on the SQLite branch.** `prisma/schema.prisma` is the SQLite schema, and `prisma/migrations/` will hold the SQLite migrations.

The Neon database itself was not touched. To use it again, check out `chore/phase2-security-fixes` (which still has these files in their original places), restore `backend/.env` from `backend/.env.neon`, and run `npx prisma generate` from `backend/` with no server running.

Do not run `prisma migrate` from this folder against any database.
