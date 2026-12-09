#!/usr/bin/env node
/*
 * Makes a consistent backup copy of the SQLite database, safely, even while the server is running.
 *
 *   npm run db:backup                      (a timestamped file in a "backups" folder beside the database)
 *   npm run db:backup -- --to D:/backups/medicare.db
 *
 * It uses SQLite's own VACUUM INTO, which writes a complete single file (recent changes that still sit in the
 * -wal companion file are included), then opens the copy and runs SQLite's integrity check on it.
 *
 * Safety: it only READS the live database. It refuses to overwrite an existing file, and it never deletes anything.
 * A backup holds patient data: store it encrypted and off the server. See docs/BACKUP_AND_RECOVERY.md.
 *
 * Exit code: 0 backup made and verified, 1 the copy failed its check, 2 could not run.
 */
const fs = require('fs');
const path = require('path');

// prisma: a connected client for the live database. verifyWith(file): opens the copy and returns the result of
// PRAGMA integrity_check (injected so the tests can use their own client).
async function backupDatabase(prisma, target, { verifyWith } = {}) {
    const file = path.resolve(target);

    if (file.includes('\0')) throw new Error('Invalid backup path.');
    if (fs.existsSync(file)) throw new Error(`Refusing to overwrite an existing file: ${file}`);

    fs.mkdirSync(path.dirname(file), { recursive: true });

    // The path comes from the person running the script; quotes are doubled so it stays one SQL string.
    await prisma.$executeRawUnsafe(`VACUUM INTO '${file.replace(/\\/g, '/').replace(/'/g, "''")}'`);

    const result = { file, bytes: fs.statSync(file).size, integrity: null };

    if (verifyWith) result.integrity = await verifyWith(file);

    return result;
}

function defaultTarget(databaseFile) {
    const now = new Date();
    const pad = value => String(value).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    return path.join(path.dirname(databaseFile), 'backups', `medicare-${stamp}.db`);
}

module.exports = { backupDatabase, defaultTarget };

if (require.main === module) {
    (async () => {
        try { require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true }); } catch { /* optional */ }

        const { isSqliteUrl, resolveDatabasePath } = require('../src/config/sqlite');
        const { checkDatabaseFile } = require('../src/config/database.settings');

        if (!isSqliteUrl(process.env.DATABASE_URL)) {
            console.error('DATABASE_URL in backend/.env must be a SQLite address such as file:C:/ProgramData/MedicareHMS/dev.db');
            process.exitCode = 2;
            return;
        }

        const live = checkDatabaseFile(process.env.DATABASE_URL);

        if (!live.ok) {
            console.error(live.message);
            process.exitCode = 2;
            return;
        }

        const argument = process.argv.indexOf('--to');
        const target = argument > -1 && process.argv[argument + 1] ? process.argv[argument + 1] : defaultTarget(resolveDatabasePath(process.env.DATABASE_URL));
        const prisma = require('../src/config/database');
        const { PrismaClient } = require('@prisma/client');

        try {
            // (No "query_only" here: SQLite treats VACUUM INTO as a write even though the live database is not changed.)
            const result = await backupDatabase(prisma, target, {
                verifyWith: async file => {
                    const copy = new PrismaClient({ datasourceUrl: `file:${file.replace(/\\/g, '/')}?connection_limit=1`, log: [] });

                    try {
                        return (await copy.$queryRawUnsafe('PRAGMA integrity_check'))[0].integrity_check;
                    } finally {
                        await copy.$disconnect();
                    }
                }
            });

            console.log(`Backup written: ${result.file}\nSize: ${(result.bytes / 1048576).toFixed(2)} MB\nIntegrity check of the copy: ${result.integrity}`);
            console.log('\nThis file holds patient data: store it encrypted and off this computer. Also copy the uploaded-files folder (see docs/BACKUP_AND_RECOVERY.md).');
            process.exitCode = result.integrity === 'ok' ? 0 : 1;
        } finally {
            await prisma.$disconnect();
        }
    })().catch(error => {
        console.error(`\nSTOPPED: ${String(error.message).split('\n').pop()}`);
        process.exitCode = 2;
    });
}
