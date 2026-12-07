#!/usr/bin/env node
/*
 * Read-only health check of the SQLite database named in backend/.env (DATABASE_URL).
 *
 *   npm run db:check          (from the project root or from backend/)
 *
 * What it reports:
 *   - the file is there and not empty (it never creates a file)
 *   - SQLite's own integrity check, and the foreign-key check
 *   - which migrations are applied, and whether any are pending
 *   - that every database protection (delete protection, append-only logs, CHECK rules, "only one current ...")
 *     is present
 *   - how many records the main tables hold
 *
 * Safety: the connection is switched to PRAGMA query_only = ON before anything else, so SQLite itself refuses
 * every write, even by mistake. It is safe to run while the server is running.
 * Exit code: 0 all clear, 1 something needs attention, 2 could not run.
 */
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true }); } catch { /* optional */ }

const { isSqliteUrl, resolveDatabasePath } = require('../src/config/sqlite');
const { checkDatabaseFile, verifyDatabase } = require('../src/config/database.settings');
const { findMissingProtections, totalMissing } = require('../src/config/integrity');

const KEY_TABLES = ['roles', 'permissions', 'user_accounts', 'departments', 'employees', 'patients', 'appointments', 'admissions', 'invoices', 'payments', 'audit_logs'];

async function main() {
    if (!isSqliteUrl(process.env.DATABASE_URL)) {
        console.error('DATABASE_URL in backend/.env must be a SQLite address such as file:C:/ProgramData/MedicareHMS/dev.db');
        return 2;
    }

    const file = checkDatabaseFile(process.env.DATABASE_URL);

    console.log(`Database file: ${resolveDatabasePath(process.env.DATABASE_URL)}`);

    if (!file.ok) {
        console.error(`\n${file.message}`);
        return 2;
    }

    const prisma = require('../src/config/database');

    try {
        await prisma.$queryRawUnsafe('PRAGMA query_only = ON'); // from here on SQLite refuses every write

        let attention = 0;
        const line = (ok, text) => { console.log(`${ok ? 'OK    ' : 'CHECK '}${text}`); if (!ok) attention += 1; };

        const integrity = (await prisma.$queryRawUnsafe('PRAGMA integrity_check'))[0].integrity_check;
        const orphans = (await prisma.$queryRawUnsafe('PRAGMA foreign_key_check')).length;

        line(integrity === 'ok', `SQLite integrity check: ${integrity}`);
        line(orphans === 0, `Foreign-key check: ${orphans === 0 ? 'no orphaned records' : `${orphans} record(s) point at something that does not exist`}`);

        const result = await verifyDatabase(prisma, { checkSettings: false });

        if (result.applied !== undefined) line(result.problems.length === 0, `Migrations applied: ${result.applied}${result.problems.length ? '' : ', none pending'}`);

        result.problems.forEach(problem => line(false, problem));
        result.warnings.forEach(warning => console.log(`NOTE   ${warning}`));

        const missing = await findMissingProtections(prisma);

        line(totalMissing(missing) === 0, `Protections: ${totalMissing(missing) === 0 ? 'all present' : 'MISSING (see above)'}`);

        const counts = [];

        for (const table of KEY_TABLES) {
            try {
                counts.push(`${table} ${Number((await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS c FROM "${table}"`))[0].c)}`);
            } catch {
                counts.push(`${table} ?`);
            }
        }

        console.log(`\nRecords: ${counts.join(', ')}`);
        console.log(attention ? `\nRESULT: ${attention} item(s) need attention.` : '\nRESULT: all clear.');

        return attention ? 1 : 0;
    } finally {
        await prisma.$disconnect();
    }
}

main().then(code => { process.exitCode = code; }).catch(error => {
    console.error(`\nSTOPPED: ${String(error.message).split('\n').pop()}`);
    process.exitCode = 2;
});
