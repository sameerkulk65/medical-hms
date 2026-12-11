const fs = require('fs');
const path = require('path');

const { resolveDatabasePath, SCHEMA_DIR } = require('./sqlite');
const { findMissingProtections, totalMissing } = require('./integrity');

// Settings that SQLite keeps per connection (apart from journal mode, which lives in the file). The application
// uses one connection, applies them at start-up, and checks them again every minute.
//
//   journal_mode = WAL       readers do not block the writer; safer against crashes
//   synchronous = NORMAL     the usual setting with WAL: durable across application crashes
//   busy_timeout = 30000     wait up to 30 s for the file instead of failing at once
//   recursive_triggers = ON  REQUIRED: without it, INSERT OR REPLACE deletes rows without firing the
//                            delete-protection triggers
//   foreign_keys = ON        Prisma sets it too; stated here so the rule is visible
const SETTINGS = [
    'PRAGMA busy_timeout = 30000',
    'PRAGMA journal_mode = WAL',
    'PRAGMA synchronous = NORMAL',
    'PRAGMA recursive_triggers = ON',
    'PRAGMA foreign_keys = ON'
];

async function applyConnectionSettings(prisma) {
    for (const statement of SETTINGS) await prisma.$queryRawUnsafe(statement);
}

async function readConnectionSettings(prisma) {
    const value = async (statement, key) => (await prisma.$queryRawUnsafe(statement))[0][key];

    return {
        foreignKeys: Number(await value('PRAGMA foreign_keys', 'foreign_keys')),
        recursiveTriggers: Number(await value('PRAGMA recursive_triggers', 'recursive_triggers')),
        busyTimeoutMs: Number(await value('PRAGMA busy_timeout', 'timeout')),
        journalMode: String(await value('PRAGMA journal_mode', 'journal_mode')).toLowerCase()
    };
}

function settingsProblems(settings) {
    const problems = [];

    if (settings.foreignKeys !== 1) problems.push('foreign keys are off');
    if (settings.recursiveTriggers !== 1) problems.push('recursive triggers are off (INSERT OR REPLACE could bypass delete protection)');

    return problems;
}

// Re-applies the settings if the connection was ever re-opened with the defaults. Returns a stop function.
function watchConnectionSettings(prisma, { intervalMs = 60000, log = console.warn } = {}) {
    const timer = setInterval(async () => {
        try {
            const problems = settingsProblems(await readConnectionSettings(prisma));

            if (problems.length) {
                log(`[db] connection settings were lost (${problems.join('; ')}). Re-applying.`);
                await applyConnectionSettings(prisma);
            }
        } catch (error) {
            log(`[db] settings check skipped: ${String(error.message).split('\n').pop()}`);
        }
    }, intervalMs);

    timer.unref();

    return () => clearInterval(timer);
}

// Checks that must pass BEFORE anything connects, because connecting to a missing file would silently create an
// empty database. Does not connect.
function checkDatabaseFile(rawUrl) {
    const file = resolveDatabasePath(rawUrl);

    if (!fs.existsSync(file)) {
        return {
            ok: false,
            file,
            message:
                `The database file was not found: ${file}\n` +
                '  It is created by the migrations. From the backend folder run:  npm run prisma:deploy\n' +
                '  (create the folder first if needed). Nothing is created automatically, so a wrong path is never mistaken for an empty hospital.'
        };
    }

    if (fs.statSync(file).size === 0) {
        return { ok: false, file, message: `The database file is empty (no tables): ${file}\n  Run from the backend folder:  npm run prisma:deploy` };
    }

    return { ok: true, file };
}

// Checks after connecting: migrations applied, none pending, every protection present. Read-only.
async function verifyDatabase(prisma, { migrationsDir = path.join(SCHEMA_DIR, 'migrations'), checkSettings = true } = {}) {
    const problems = [];
    const warnings = [];

    let applied = [];

    try {
        applied = (await prisma.$queryRawUnsafe('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).map(row => row.migration_name);
    } catch {
        return { ok: false, problems: ['The database has no migration history (_prisma_migrations). Run:  npm run prisma:deploy'], warnings };
    }

    const available = fs.existsSync(migrationsDir)
        ? fs.readdirSync(migrationsDir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
        : [];
    const pending = available.filter(name => !applied.includes(name));

    if (pending.length) problems.push(`${pending.length} migration(s) are not applied yet (${pending.join(', ')}). Run:  npm run prisma:deploy`);

    const unknown = applied.filter(name => !available.includes(name));

    if (unknown.length) warnings.push(`The database has migrations that this code does not know: ${unknown.join(', ')}.`);

    const missing = await findMissingProtections(prisma);

    if (totalMissing(missing)) {
        problems.push(
            'Database protections are missing: ' +
            [...missing.triggers.map(name => `trigger ${name}`), ...missing.indexes.map(name => `index ${name}`), ...missing.checks.map(name => `check ${name}`)].join(', ') +
            '. The server will not run without them: re-apply the integrity migration.'
        );
    }

    const settings = await readConnectionSettings(prisma);

    // (a read-only tool such as check-database.js does not apply the settings, so it does not judge them)
    if (checkSettings) problems.push(...settingsProblems(settings).map(text => `Connection setting: ${text}.`));

    return { ok: problems.length === 0, problems, warnings, settings, applied: applied.length };
}

module.exports = { SETTINGS, applyConnectionSettings, readConnectionSettings, settingsProblems, watchConnectionSettings, checkDatabaseFile, verifyDatabase };
