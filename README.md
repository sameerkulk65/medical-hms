# Medicare HMS – Integrated v2 workspace

## Current status

This folder combines the untouched Medicare HMS v1 application with the Stage 2 v2 database design.

**This is not yet a completed or runnable v2 application.** Stage 2 delivered a database design and planning documents only. The v2 backend runtime, React frontend, API routes, authentication implementation, database migrations, tests and deployment configuration have not been built yet.

## Folder guide

- `legacy-v1/` – original Node.js/Express/MongoDB/vanilla-JavaScript application, copied from the supplied `medicare-hms.zip`. Its source files were not edited.
- `backend/prisma/schema.prisma` – proposed PostgreSQL data model (design only).
- `backend/prisma/permissions.matrix.json` – nine roles and their permission scopes (design data).
- `backend/.env.example` – placeholder environment variables; it contains no real credentials.
- `docs/` – database, permissions, folder structure and additional SQL constraints.

## Important safety notes

1. Do not run the SQL constraints or Prisma migrations against production.
2. Do not put real credentials in `.env.example`; create a local `.env` only when Stage 3 setup is ready.
3. Keep the original MongoDB database and the original v1 ZIP as separate backups.
4. The `legacy-v1/` application still uses MongoDB. The new Prisma schema describes a proposed PostgreSQL design; it is not connected to v1.
5. Do not treat this project as suitable for real patient data until security, privacy, compliance, backup, access-control and clinical workflow reviews are completed.

## Suggested next development work

Stage 3 should create a separate v2 backend and React frontend, install dependencies, validate Prisma using a locally available Prisma CLI, create a disposable local/development PostgreSQL database, generate and test migrations there, and add automated tests. Only after those checks should a hosted development database such as Neon be considered.

## Original v1 provenance

The files under `legacy-v1/` were extracted from the provided `medicare-hms.zip`. The original ZIP SHA-256 was:

`e4551ff6f5cc5f87f8d0db125f97c0eaefb1fac1862be5e613f851845fa8af86`
