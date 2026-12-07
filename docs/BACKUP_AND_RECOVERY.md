# Backup and recovery (SQLite)

Medicare HMS keeps two kinds of data. **Both must be backed up, and restored to the same point in time**, otherwise records can point at files that are missing.

| Data | Where | How to protect it |
|---|---|---|
| Records (patients, appointments, billing, audit log, users...) | One SQLite file, for example `C:\ProgramData\MedicareHMS\dev.db` (plus two small companion files while the server runs, `dev.db-wal` and `dev.db-shm`) | The steps below |
| Uploaded patient files (PDF, JPG, PNG) | The folder `backend/storage/patient-documents/` (or `DOCUMENT_STORAGE_DIR`) | Copy the folder |

Secrets (`backend/.env`: the database path, JWT secrets, SMTP password) are in neither. Keep them in a password manager or secrets store. If the `JWT_*` secrets change, everyone is signed out; that is safe.

> This document describes what to do. The application does not schedule backups, and a restore has not been rehearsed for this project. Treat the recovery steps as untested until you run the drill at the end.
>
> The earlier PostgreSQL (Neon) database was not modified by the move to SQLite and still exists as it was. Keep it as an extra safety copy until you are confident in the SQLite database. It does not receive new records.

## Why the file must not be in OneDrive

A SQLite database is a live file that the server changes all the time. OneDrive, Dropbox and similar tools lock files, upload half-written copies and can create "conflicted copy" duplicates, which can corrupt the database. Keep the active file in a normal folder such as `C:\ProgramData\MedicareHMS\`, restrict that folder to the account that runs the server, and make your backups into a synced folder if you want them copied off the computer (a finished backup file is safe to sync).

## 1. Back up the database (safe while the server runs)

Do **not** just copy `dev.db` while the server is running: recent changes may still be in the `-wal` companion file. Use SQLite's own online backup, which gives a complete, consistent single file. From the `backend` folder:

```powershell
npm run db:backup
```

It writes a timestamped file into a `backups` folder beside the database (or give a place with `npm run db:backup -- --to D:/backups/medicare.db`). It uses SQLite's `VACUUM INTO`, which writes a complete copy even while the server is working, then opens the copy and runs `PRAGMA integrity_check` on it. It only reads the live database, and it refuses to overwrite an existing file. If you prefer to do it by hand with the `sqlite3` command-line tool:

```powershell
sqlite3 "C:\ProgramData\MedicareHMS\dev.db" ".backup 'D:\backups\medicare-20261130.db'"
```

Or stop the server first (`npm run stop`) and copy `dev.db` together with `dev.db-wal` and `dev.db-shm` if they exist.

Rules for backups:

- A backup holds patient data. Store it **encrypted** and off the server (BitLocker on the drive, or an encrypted archive).
- Take it **before every migration** and at least daily while the hospital is in use. Keep 8 weeks.
- Test a copy now and then (section 4). A backup you have never opened is a hope, not a backup.

## 2. Back up the uploaded files

The storage folder holds files named by random keys; the database records which patient each belongs to. Copy the whole folder, preserving its structure.

```powershell
robocopy "backend\storage\patient-documents" "D:\backups\medicare-files\$(Get-Date -Format yyyyMMdd)" /E /COPY:DAT /R:1 /W:1
```

- Take the file copy and the database backup **at the same time**, and keep them as a pair.
- Files are only ever added: removing a document in the application marks it removed and keeps the file, so a copy never loses a file the database still refers to.
- If you deploy on a host with a disk that is wiped on every deploy, uploaded files and the database will be lost: use a persistent local disk.

## 3. Recovery

**Records wrong or deleted by mistake.** The database refuses to delete patients, invoices, payments, admissions and other protected records, and the audit log cannot be edited, so most mistakes are corrected in the application (archive, change status, add a correcting entry). If the data itself is damaged, restore from a backup (below). Records created after the backup are lost, except what the audit log holds.

**Restore a backup.**

1. Stop the server: `npm run stop`.
2. Keep the damaged file: rename it, for example `dev.db.damaged`, with its `-wal` and `-shm` files. **Do not delete it** until the restored system has been checked.
3. Copy the backup into place as `dev.db`.
4. Restore the matching uploaded-files copy into `DOCUMENT_STORAGE_DIR` if the folder was lost or changed.
5. From `backend`, run `npm run db:check`. It must say "all clear" (integrity ok, no orphaned records, migrations applied, all protections present).
6. Start the server (`npm start`), sign in, open a patient with documents, download one, and open the audit log.

**Server lost.** Deploy the code, restore the `.env` secrets, restore the latest database backup to the path in `DATABASE_URL`, restore the files copy into `DOCUMENT_STORAGE_DIR`, then run `npm run db:check`.

**File corrupted** (the server refuses to start, or `db:check` reports an integrity problem): do not keep running on it. Restore the latest backup. If you need records newer than the backup, a damaged file can sometimes still be read with `sqlite3 dev.db ".recover"`: do this on a copy and ask for help.

**Credentials leaked.** Rotate the JWT secrets and the SMTP password (everyone is signed out) and review the audit log (`LOGIN`, `LOGIN_FAILED`, `AUDIT_EXPORT`, document `DOWNLOAD` events) for the period. There is no database password to rotate with SQLite: protect the file with the operating system instead.

## 4. Recovery drill (do this once, then every quarter)

Until this has been done, you do not know that your backups work.

1. Copy the latest backup and the matching files copy to a temporary folder.
2. Point a copy of `backend/.env` (`DATABASE_URL`, `DOCUMENT_STORAGE_DIR`, a different `PORT`) at them and run `npm run db:check`, then start the server.
3. Sign in, open a patient that has documents, download one, and open the audit log.
4. Write down how long it took and what was missing. Delete the temporary copies afterwards (they hold patient data).

## 5. Protecting the live file

- Encrypt the drive (BitLocker) so a stolen computer does not give away patient records.
- Allow only the account that runs the server (and administrators) to open `C:\ProgramData\MedicareHMS\`.
- Keep antivirus from locking the file during backups (exclude the folder from real-time scanning if it causes "database is locked" messages).
- Never run `prisma migrate reset` or `prisma db push` against the real file. Schema changes are applied only with `npm run prisma:deploy`, after a backup.
