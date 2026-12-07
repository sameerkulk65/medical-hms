// Unit tests for the SQLite configuration code (no database needed) and guards against PostgreSQL-only code
// creeping back in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { freshRequire } = require('./helpers');

const BACKEND = path.resolve(__dirname, '..');
const sqlite = require('../src/config/sqlite');

// ---- database address -----------------------------------------------------------------------------------

test('sqlite: only file: addresses are SQLite addresses', () => {
    assert.equal(sqlite.isSqliteUrl('file:C:/ProgramData/MedicareHMS/dev.db'), true);
    assert.equal(sqlite.isSqliteUrl('  FILE:./dev.db '), true);

    for (const value of ['postgresql://user:pw@host/db', 'postgres://x', 'mysql://x', '', undefined, null, 'C:/data/dev.db']) assert.equal(sqlite.isSqliteUrl(value), false, String(value));
});

test('sqlite: paths resolve the way the Prisma command line resolves them', () => {
    const base = path.resolve(os.tmpdir(), 'schema-folder');

    assert.equal(sqlite.resolveDatabasePath('file:./dev.db', base), path.resolve(base, 'dev.db'));
    assert.equal(sqlite.resolveDatabasePath('file:../data/hospital.db', base), path.resolve(base, '..', 'data', 'hospital.db'));
    assert.equal(sqlite.resolveDatabasePath('file:./dev.db?connection_limit=1', base), path.resolve(base, 'dev.db'), 'parameters are not part of the path');
    assert.equal(sqlite.resolveDatabasePath('"file:./with%20space/dev.db"', base), path.resolve(base, 'with space', 'dev.db'), 'quotes and percent-encoding');

    // the default base is backend/prisma, where schema.prisma lives
    assert.equal(sqlite.resolveDatabasePath('file:./dev.db'), path.join(BACKEND, 'prisma', 'dev.db'));

    if (process.platform === 'win32') {
        assert.equal(sqlite.resolveDatabasePath('file:C:/ProgramData/MedicareHMS/dev.db'), 'C:\\ProgramData\\MedicareHMS\\dev.db');
        assert.equal(sqlite.resolveDatabasePath('file:///C:/ProgramData/MedicareHMS/dev.db'), 'C:\\ProgramData\\MedicareHMS\\dev.db');
        assert.equal(sqlite.resolveDatabasePath('file:C:\\ProgramData\\MedicareHMS\\dev.db'), 'C:\\ProgramData\\MedicareHMS\\dev.db');
    }

    assert.throws(() => sqlite.resolveDatabasePath('postgresql://host/db'), /must start with file:/);
    assert.throws(() => sqlite.resolveDatabasePath('file:'), /no file path/);
});

test('sqlite: the run-time address is absolute, limited to one connection, and keeps parameters the user set', () => {
    const base = path.resolve(os.tmpdir(), 'schema-folder');
    const url = sqlite.runtimeUrl('file:./dev.db', base);
    const query = new URLSearchParams(url.split('?')[1]);

    assert.ok(url.startsWith('file:'));
    assert.ok(!url.includes('\\'), 'forward slashes only');
    assert.equal(url.split('?')[0].replace(/^file:/, ''), path.resolve(base, 'dev.db').replace(/\\/g, '/'));
    assert.equal(query.get('connection_limit'), '1');
    assert.equal(query.get('socket_timeout'), '30');
    assert.equal(query.get('pool_timeout'), '30');

    const custom = new URLSearchParams(sqlite.runtimeUrl('file:./dev.db?socket_timeout=5&connection_limit=1', base).split('?')[1]);

    assert.equal(custom.get('socket_timeout'), '5', 'an explicit value wins');
});

test('sqlite: files in synced folders are recognised', () => {
    for (const bad of ['C:\\Users\\Ann\\OneDrive\\Desktop\\hms\\dev.db', 'C:/Users/Ann/OneDrive - Contoso/data/dev.db', 'D:/Dropbox/hms/dev.db', '/home/ann/Google Drive/hms/dev.db', 'C:/Users/Ann/iCloud Drive/x.db']) {
        assert.equal(sqlite.isInSyncedFolder(bad), true, bad);
    }

    for (const good of ['C:/ProgramData/MedicareHMS/dev.db', 'C:\\data\\hospital.db', '/var/lib/medicare/dev.db', 'D:/MyOneDriveBackup/dev.db']) {
        assert.equal(sqlite.isInSyncedFolder(good), false, good);
    }
});

test('sqlite: the database tag identifies a file without revealing its path', () => {
    const tag = sqlite.databaseTag('file:C:/ProgramData/MedicareHMS/dev.db');

    assert.match(tag, /^[0-9a-f]{8}$/);
    assert.equal(sqlite.databaseTag('file:C:/ProgramData/MedicareHMS/dev.db'), tag, 'stable');
    assert.notEqual(sqlite.databaseTag('file:C:/ProgramData/Other/dev.db'), tag);
    assert.equal(sqlite.databaseTag('postgresql://x'), null);
});

// ---- environment validation -----------------------------------------------------------------------------------

function withEnv(values, fn) {
    const saved = { ...process.env };

    Object.assign(process.env, values);

    try {
        return fn();
    } finally {
        process.env = saved;
    }
}

test('environment: a PostgreSQL address stops the server, and the message hides the credentials', () => {
    const { validateEnv } = freshRequire('../src/config/env');

    withEnv({ DATABASE_URL: 'postgresql://admin:SuperSecret@ep-x-pooler.neon.tech/neondb', JWT_ACCESS_SECRET: 'x'.repeat(40) }, () => {
        assert.throws(() => validateEnv(), error => /SQLite/.test(error.message) && !/SuperSecret|ep-x-pooler|admin/.test(error.message));
    });
});

test('environment: a synced folder gets a warning, a normal folder does not, and DIRECT_URL is no longer needed', () => {
    const { validateEnv } = freshRequire('../src/config/env');

    withEnv({ DATABASE_URL: 'file:C:/Users/Ann/OneDrive/Desktop/hms/dev.db', JWT_ACCESS_SECRET: 'x'.repeat(40) }, () => {
        assert.ok(validateEnv().some(text => /synced folder/.test(text)));
    });

    withEnv({ DATABASE_URL: 'file:C:/ProgramData/MedicareHMS/dev.db', JWT_ACCESS_SECRET: 'x'.repeat(40) }, () => {
        delete process.env.DIRECT_URL;
        assert.ok(!validateEnv().some(text => /synced folder/.test(text)));
    });
});

// ---- start-up file check ------------------------------------------------------------------------------------------

test('start-up: a missing or empty database file is reported and never created', () => {
    const { checkDatabaseFile } = require('../src/config/database.settings');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-config-'));

    try {
        const file = path.join(dir, 'absent.db');
        const missing = checkDatabaseFile(`file:${file.replace(/\\/g, '/')}`);

        assert.equal(missing.ok, false);
        assert.match(missing.message, /not found/);
        assert.match(missing.message, /prisma:deploy/);
        assert.equal(fs.existsSync(file), false, 'checking must not create the file');

        const empty = path.join(dir, 'empty.db');

        fs.writeFileSync(empty, '');
        assert.equal(checkDatabaseFile(`file:${empty.replace(/\\/g, '/')}`).ok, false);
        assert.match(checkDatabaseFile(`file:${empty.replace(/\\/g, '/')}`).message, /empty/);

        const real = path.join(dir, 'real.db');

        fs.writeFileSync(real, 'SQLite format 3\0');
        assert.equal(checkDatabaseFile(`file:${real.replace(/\\/g, '/')}`).ok, true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('connection settings: problems are described, and lost settings are re-applied by the watcher', async () => {
    const settings = require('../src/config/database.settings');

    assert.deepEqual(settings.settingsProblems({ foreignKeys: 1, recursiveTriggers: 1 }), []);
    assert.equal(settings.settingsProblems({ foreignKeys: 0, recursiveTriggers: 1 }).length, 1);
    assert.match(settings.settingsProblems({ foreignKeys: 1, recursiveTriggers: 0 })[0], /INSERT OR REPLACE/);
    assert.ok(settings.SETTINGS.includes('PRAGMA recursive_triggers = ON'));
    assert.ok(settings.SETTINGS.includes('PRAGMA journal_mode = WAL'));
    assert.ok(settings.SETTINGS.includes('PRAGMA foreign_keys = ON'));

    // a fake connection that "forgot" its settings
    const statements = [];
    const fake = {
        $queryRawUnsafe: async sql => {
            statements.push(sql);

            if (/PRAGMA foreign_keys$/.test(sql)) return [{ foreign_keys: 1 }];
            if (/PRAGMA recursive_triggers$/.test(sql)) return [{ recursive_triggers: 0 }];
            if (/PRAGMA busy_timeout$/.test(sql)) return [{ timeout: 5000 }];
            if (/PRAGMA journal_mode$/.test(sql)) return [{ journal_mode: 'delete' }];

            return [];
        }
    };
    const logs = [];
    const stop = settings.watchConnectionSettings(fake, { intervalMs: 20, log: message => logs.push(message) });

    await new Promise(resolve => setTimeout(resolve, 120));
    stop();

    assert.ok(logs.some(message => /settings were lost/.test(message)));
    assert.ok(statements.includes('PRAGMA recursive_triggers = ON'), 'the setting was applied again');
});

// ---- write locks -------------------------------------------------------------------------------------------------------

test('locks: lockRow issues one parameterised no-op update and refuses odd table or column names', async () => {
    const { lockRow } = require('../src/utils/locks');
    const calls = [];
    const tx = { $executeRawUnsafe: async (sql, ...params) => { calls.push({ sql, params }); return 1; } };

    await lockRow(tx, 'beds', 'bed-1');
    await lockRow(tx, 'doctor_profiles', 'doc-1', 'employeeId');

    assert.deepEqual(calls[0], { sql: 'UPDATE "beds" SET "id" = "id" WHERE "id" = ?', params: ['bed-1'] });
    assert.deepEqual(calls[1], { sql: 'UPDATE "doctor_profiles" SET "employeeId" = "employeeId" WHERE "employeeId" = ?', params: ['doc-1'] });

    for (const [table, column] of [['beds; DROP TABLE patients', 'id'], ['beds', 'id"; --'], ['', 'id'], ['bed s', 'id'], ['beds', '']]) {
        await assert.rejects(lockRow(tx, table, 'x', column), /Invalid lock target/, `${table} / ${column}`);
    }

    assert.equal(calls.length, 2, 'nothing was sent for the refused names');
});

// ---- date-only columns -------------------------------------------------------------------------------------------------

test('date-only: the list matches the date columns of the PostgreSQL schema exactly', () => {
    const { DATE_ONLY_FIELDS } = require('../src/config/dateOnly');
    const source = fs.readFileSync(path.join(BACKEND, 'prisma', 'postgres', 'schema.prisma'), 'utf8').split(/\r?\n/);
    const found = {};
    let model = null;

    for (const line of source) {
        const start = line.match(/^model (\w+) \{/);

        if (start) model = start[1];
        if (/^\}/.test(line)) model = null;
        if (model && /@db\.Date\b/.test(line)) (found[model] = found[model] || []).push(line.trim().split(/\s+/)[0]);
    }

    const sorted = value => Object.fromEntries(Object.entries(value).sort().map(([key, list]) => [key, [...list].sort()]));

    assert.deepEqual(sorted(DATE_ONLY_FIELDS), sorted(found));
    assert.equal(Object.values(found).flat().length, 21);
});

test('date-only: values are cut to midnight UTC, nulls and invalid values are left alone, nested writes are covered', () => {
    const { toMidnightUtc, normalizeData } = require('../src/config/dateOnly');

    assert.equal(toMidnightUtc(new Date('2026-05-17T23:59:59.999Z')).toISOString(), '2026-05-17T00:00:00.000Z');
    assert.equal(toMidnightUtc('2026-05-17T15:45:00+05:30').toISOString(), '2026-05-17T00:00:00.000Z', 'the UTC calendar date (10:15 UTC)');
    assert.equal(toMidnightUtc('2026-05-17').toISOString(), '2026-05-17T00:00:00.000Z');
    assert.equal(toMidnightUtc(null), null);
    assert.equal(toMidnightUtc(undefined), undefined);
    assert.equal(toMidnightUtc('not a date'), 'not a date', 'left for Prisma to refuse');
    assert.equal(toMidnightUtc(42), 42);

    const field = (kind, type) => ({ kind, type });
    const models = new Map([
        ['Employee', { fields: new Map([['dateOfBirth', field('scalar')], ['createdAt', field('scalar')], ['history', field('object', 'EmploymentHistory')], ['leaves', field('object', 'LeaveRecord')]]) }],
        ['EmploymentHistory', { fields: new Map([['effectiveDate', field('scalar')], ['createdAt', field('scalar')]]) }],
        ['LeaveRecord', { fields: new Map([['startDate', field('scalar')], ['endDate', field('scalar')]]) }]
    ]);
    const stamp = new Date('2026-05-17T15:45:30.000Z');
    const out = normalizeData('Employee', {
        dateOfBirth: stamp, createdAt: stamp,
        history: { create: [{ effectiveDate: stamp, createdAt: stamp }], createMany: { data: [{ effectiveDate: stamp }] }, update: { where: { id: 1 }, data: { effectiveDate: { set: stamp } } } },
        leaves: { upsert: { where: { id: 1 }, create: { startDate: stamp, endDate: stamp }, update: { endDate: stamp } }, connectOrCreate: { where: { id: 2 }, create: { startDate: stamp, endDate: stamp } } }
    }, models);
    const day = '2026-05-17T00:00:00.000Z';

    assert.equal(out.dateOfBirth.toISOString(), day);
    assert.equal(out.createdAt.toISOString(), stamp.toISOString(), 'a timestamp column is untouched');
    assert.equal(out.history.create[0].effectiveDate.toISOString(), day);
    assert.equal(out.history.create[0].createdAt.toISOString(), stamp.toISOString());
    assert.equal(out.history.createMany.data[0].effectiveDate.toISOString(), day);
    assert.equal(out.history.update.data.effectiveDate.set.toISOString(), day);
    assert.equal(out.leaves.upsert.create.startDate.toISOString(), day);
    assert.equal(out.leaves.upsert.update.endDate.toISOString(), day);
    assert.equal(out.leaves.connectOrCreate.create.endDate.toISOString(), day);
});

// ---- integrity lists --------------------------------------------------------------------------------------------------------

test('integrity: the start-up protection lists match the migration files', () => {
    const integrity = require('../src/config/integrity');
    const migrations = fs.readdirSync(path.join(BACKEND, 'prisma', 'migrations'), { withFileTypes: true }).filter(entry => entry.isDirectory())
        .map(entry => fs.readFileSync(path.join(BACKEND, 'prisma', 'migrations', entry.name, 'migration.sql'), 'utf8')).join('\n');

    const names = (pattern) => [...migrations.matchAll(pattern)].map(match => match[1]).sort();

    assert.deepEqual(names(/CREATE TRIGGER "([^"]+)"/g), [...integrity.TRIGGERS].sort());
    assert.deepEqual(names(/CREATE UNIQUE INDEX "(uq_[^"]+)"/g), [...integrity.PARTIAL_UNIQUE_INDEXES].sort());
    assert.deepEqual(names(/CONSTRAINT "(ck_[^"]+)" CHECK/g), [...integrity.CHECK_CONSTRAINTS].sort());
    assert.equal(integrity.TRIGGERS.length, 35);
    assert.equal(integrity.PARTIAL_UNIQUE_INDEXES.length, 8);
    assert.equal(integrity.CHECK_CONSTRAINTS.length, 27);
});

// ---- error answers -----------------------------------------------------------------------------------------------------------

test('errors: SQLite refusals get clear, safe answers', () => {
    const { mapError } = require('../src/middleware/error.middleware');
    const known = (code, meta = {}) => Object.assign(new Error('prisma'), { name: 'PrismaClientKnownRequestError', code, meta });

    const duplicate = (modelName, target) => mapError(known('P2002', { modelName, target })).message;

    assert.equal(duplicate('Admission', ['patientId']), 'This patient already has an open admission.');
    assert.equal(duplicate('BedAllocation', ['bedId']), 'That bed is already in use.');
    assert.equal(duplicate('BedAllocation', ['admissionId']), 'This admission already has a current bed.');
    assert.equal(duplicate('NurseWardAssignment', ['nurseId']), 'This nurse already has an open ward assignment. End it before assigning another ward.');
    assert.equal(duplicate('Appointment', ['doctorId', 'scheduledStart']), 'Doctor already has an appointment during this time.');
    assert.equal(duplicate('UserAccount', ['email']), 'A record with these details already exists.');
    assert.equal(duplicate('PatientInsurance', ['providerId', 'policyNumber', 'patientId']), 'A record with these details already exists.', 'only the exact rule gets the specific text');
    assert.equal(mapError(known('P2002', { modelName: 'Admission', target: ['patientId'] })).status, 409);

    assert.equal(mapError(known('P2003')).status, 409);
    assert.match(mapError(known('P2003')).message, /protected/);

    const raw = text => mapError(known('P2010', { code: '1811', message: text }));

    assert.equal(raw('UNIQUE constraint failed: payments.receiptNumber').code, 'DUPLICATE_RECORD');
    assert.equal(raw('FOREIGN KEY constraint failed').code, 'RELATED_RECORD');
    assert.equal(raw('Records in patients cannot be deleted. Archive or change the status instead.').code, 'PROTECTED_RECORD');
    assert.equal(raw('The audit_logs table is append-only.').code, 'PROTECTED_RECORD');
    assert.equal(raw('CHECK constraint failed: ck_payment_positive').code, 'DATA_RULE');
    assert.equal(raw('Employee is not a doctor').code, 'DATA_RULE');
    assert.equal(raw('something unexpected').status, 500, 'an unknown raw failure stays a server error');
    assert.ok(!JSON.stringify(raw('CHECK constraint failed: ck_payment_positive')).includes('ck_payment_positive'), 'internal rule names are not shown');

    const busy = mapError(known('P1008'));

    assert.equal(busy.status, 503);
    assert.equal(busy.code, 'DATABASE_BUSY');
    assert.equal(mapError(known('P2024')).status, 503);
    assert.equal(mapError(known('P9999')).status, 500);
});

// ---- no PostgreSQL-only code left ----------------------------------------------------------------------------------------------

function sourceFiles(dir, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            if (!['node_modules', 'postgres', 'migrations', 'storage', 'logs', 'test'].includes(entry.name)) sourceFiles(full, found);
        } else if (entry.name.endsWith('.js')) {
            found.push(full);
        }
    }

    return found;
}

const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');

test('guard: no PostgreSQL-only construct is left in the application, scripts or seeds', () => {
    const forbidden = [
        [/mode:\s*['"]insensitive['"]/, 'case-insensitive search option (SQLite does not support it)'],
        [/FOR UPDATE/i, 'row lock (use lockRow)'],
        [/::uuid|::text|::int\b/i, 'PostgreSQL cast'],
        [/to_regclass|information_schema|pg_catalog|pg_type|pg_constraint/i, 'PostgreSQL catalogue'],
        [/skipDuplicates/, 'createMany skipDuplicates (not available on SQLite)'],
        [/\bILIKE\b/i, 'ILIKE'],
        [/@db\./, 'native type attribute'],
        [/\bDIRECT_URL\b/, 'DIRECT_URL (PostgreSQL only)'],
        [/postgres(ql)?:\/\//i, 'a PostgreSQL address']
    ];
    const roots = [path.join(BACKEND, 'src'), path.join(BACKEND, 'prisma', 'seed'), path.join(BACKEND, 'scripts'), path.resolve(BACKEND, '..', 'scripts')];
    const problems = [];

    for (const root of roots) {
        for (const file of sourceFiles(root)) {
            const code = withoutComments(fs.readFileSync(file, 'utf8'));

            for (const [pattern, why] of forbidden) {
                // error.middleware and env.js mention the word PostgreSQL only in comments/messages, never as an address
                if (pattern.test(code)) problems.push(`${path.relative(BACKEND, file)}: ${why}`);
            }
        }
    }

    assert.deepEqual(problems, []);
});

test('guard: nothing in the application replaces rows with INSERT OR REPLACE / REPLACE INTO (it would bypass delete protection without recursive triggers)', () => {
    const roots = [path.join(BACKEND, 'src'), path.join(BACKEND, 'prisma', 'seed'), path.join(BACKEND, 'scripts')];
    const problems = [];

    for (const root of roots) {
        for (const file of sourceFiles(root)) {
            if (/INSERT\s+OR\s+REPLACE\s+INTO|REPLACE\s+INTO/i.test(withoutComments(fs.readFileSync(file, 'utf8')))) problems.push(path.relative(BACKEND, file));
        }
    }

    assert.deepEqual(problems, []);
});
