# Backup and recovery

Medicare HMS keeps two kinds of data. **Both must be backed up, and restored to the same point in time**, otherwise records can point at files that are missing.

| Data | Where | How it is protected |
|---|---|---|
| Records (patients, appointments, billing, audit log, users...) | Neon PostgreSQL | Neon's own history and branching (below) |
| Uploaded patient files (PDF, JPG, PNG) | The backend server's disk: `backend/storage/patient-documents/` (or `DOCUMENT_STORAGE_DIR`) | **You** must back this folder up. It is not in the database and not in git |

Secrets (`backend/.env`: database URLs, JWT secrets, SMTP password) are in neither. Keep them in a password manager or secrets store. If `JWT_*` secrets change, everyone is signed out; that is safe.

> This document describes what to do. No backup is scheduled by the application, and a restore has not been rehearsed for this project. Treat the recovery steps as untested until you run the drill at the end.

## 1. Database

**Neon point-in-time restore (recommended).** Neon keeps change history for a retention window that depends on your plan (check it in the Neon console under Project settings, Storage or History). Within that window you can create a **branch from a past time**. That gives you a full copy of the database as it was, without touching the live one.

1. In the Neon console choose the project, open Branches, create a branch from a point in time before the problem.
2. Copy that branch's connection strings (pooled and direct).
3. Check it first: point a *separate* copy of `backend/.env` at the branch and run the application against it, or connect with pgAdmin and look at the data.
4. To make the branch the live database, change `DATABASE_URL` and `DIRECT_URL` on the server to the branch's strings and restart the backend. (Or use Neon's restore feature to restore the main branch in place, which keeps the same connection strings.)
5. Keep the old branch until you are sure.

**Logical dump (an independent copy, recommended weekly).** Neon history is not a substitute for a copy you hold yourself. From a computer with PostgreSQL client tools installed, using the **direct** (not pooled) connection string:

```powershell
pg_dump --format=custom --no-owner --file "medicare-$(Get-Date -Format yyyyMMdd).dump" "<DIRECT_URL>"
```

Store the file somewhere other than the server, encrypted, because it contains patient data. Do not paste the connection string into chat, tickets or scripts you commit.

To restore a dump into a **new, empty** database (never into the live one):

```powershell
pg_restore --no-owner --dbname "<NEW_DATABASE_DIRECT_URL>" "medicare-YYYYMMDD.dump"
```

Then point the application at it, as in step 4 above.

**Never** run `prisma migrate reset` or `prisma db push` against a database that holds real data. Schema changes are applied only with `npm run prisma:deploy` (additive migrations).

## 2. Uploaded files

The storage folder holds files named by random keys; the database records which patient each belongs to. Copy the whole folder, preserving its structure.

```powershell
robocopy "backend\storage\patient-documents" "D:\backups\medicare-files\$(Get-Date -Format yyyyMMdd)" /E /COPY:DAT /R:1 /W:1
```

- Take the file copy and the database dump **at the same time**, and keep them as a pair.
- Files are only ever added: removing a document in the application marks it removed and keeps the file, so a copy never loses a file the database still refers to.
- Store the copies encrypted and off the server. They are medical records.
- If you deploy on a host with a disk that is wiped on every deploy, uploaded files will be lost: use a persistent volume, or plan object storage first.

## 3. Suggested schedule

| What | How often | Keep |
|---|---|---|
| Neon history | Continuous (automatic) | Per your plan's window |
| Database dump | Weekly, and before any migration | 8 weeks |
| Uploaded files copy | Daily if people upload daily, otherwise weekly | 8 weeks |
| Copy of `.env` secrets | When they change | Latest |

## 4. Before a migration

1. Make a dump (section 1) and a files copy.
2. Run `npm run prisma:status` to see what is pending.
3. Apply with `npm run prisma:deploy`.
4. Run the application and open the dashboard, a patient and the audit log.

## 5. Recovery drill (do this once, then every quarter)

Until this has been done, you do not know that your backups work.

1. Restore the latest dump into a new empty Neon branch or database.
2. Restore the matching files copy into a temporary folder.
3. Start a copy of the backend with `DATABASE_URL`, `DIRECT_URL` and `DOCUMENT_STORAGE_DIR` pointing at the restored copies, on a different port.
4. Sign in, open a patient that has documents, and download one. Open the audit log.
5. Write down how long it took and what was missing. Delete the temporary copies afterwards (they hold patient data).

## 6. Disaster checklist

- **Records wrong or deleted by mistake:** Neon point-in-time branch from before the change, compare, then switch (section 1).
- **Server lost:** deploy the code, restore `.env` secrets, point at the same Neon database, restore the files copy into `DOCUMENT_STORAGE_DIR`.
- **Database lost or corrupted:** restore the latest dump into a new database, restore the files copy of the same date, switch `DATABASE_URL` and `DIRECT_URL`. Records created after the dump are gone unless Neon history can supply them.
- **Credentials leaked:** rotate the Neon password, the JWT secrets and the SMTP password; everyone is signed out. Review the audit log (`LOGIN`, `LOGIN_FAILED`, `AUDIT_EXPORT`, document `DOWNLOAD` events) for the period.
