// Integrity tests against a REAL SQLite database (not the fake database used by the other tests).
//
// A temporary database is built from prisma/schema.prisma and prisma/migrations by the same Prisma commands
// the real database will use (see sqlite-helper.js), then every protection is attacked with real SQL and real
// Prisma Client calls: CHECK constraints, partial unique indexes, delete protection, append-only logs,
// doctor/nurse profile rules, and foreign-key behaviour. Nothing here touches Neon or any permanent database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTemporaryDatabase, runPrisma, forward, BACKEND } = require('./sqlite-helper');

let db; // { prisma, run, query, ... }

// The real database files, noted before anything runs, so the last test can prove they were not touched.
const realDatabases = new Map([
    path.join(BACKEND, 'prisma', 'dev.db'),
    'C:\\ProgramData\\MedicareHMS\\dev.db'
].map(file => [file, fs.existsSync(file) ? fs.statSync(file) : null]));
let counter = 0;
const NOW = Date.now();
const DAY = 86400000;
const uniq = prefix => `${prefix}-${++counter}-${Math.random().toString(36).slice(2, 7)}`;

test.before(async () => {
    db = await createTemporaryDatabase();
    // The application will set this on every connection (see the migration notes).
    await db.run('PRAGMA recursive_triggers = ON');
});

test.after(async () => { if (db) await db.close(); });

// ---- helpers -------------------------------------------------------------------------------------------

const quote = name => `"${name}"`;
const num = value => Number(value);
const tableInfo = new Map();

async function columnsOf(table) {
    if (!tableInfo.has(table)) tableInfo.set(table, await db.query(`PRAGMA table_info(${quote(table)})`));

    return tableInfo.get(table);
}

// A harmless value for a required column, so a test only has to state what it is testing.
function autofill(column) {
    switch (String(column.type).toUpperCase()) {
        case 'TEXT': return uniq(column.name);
        case 'INTEGER': return 1;
        case 'BOOLEAN': return 0;
        case 'DECIMAL': return 1;
        case 'DATETIME': return NOW;
        case 'JSONB': return '[]';
        default: throw new Error(`No dummy value for ${column.name} (${column.type})`);
    }
}

// Inserts one row with real SQL. Required columns without a default are filled in; `overrides` win.
async function insert(table, overrides = {}) {
    const columns = await columnsOf(table);
    const known = new Set(columns.map(column => column.name));

    for (const name of Object.keys(overrides)) assert.ok(known.has(name), `${table} has no column ${name}`);

    const values = {};

    for (const column of columns) {
        if (column.name in overrides) values[column.name] = overrides[column.name];
        else if (column.notnull && column.dflt_value === null) values[column.name] = autofill(column);
    }

    const names = Object.keys(values);

    await db.run(`INSERT INTO ${quote(table)} (${names.map(quote).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...names.map(name => values[name]));

    return values;
}

async function count(table, where = '1 = 1', ...params) {
    const rows = await db.query(`SELECT COUNT(*) AS c FROM ${quote(table)} WHERE ${where}`, ...params);

    return num(rows[0].c);
}

// Runs `fn` with foreign keys switched off, so a test can isolate one rule without building a whole record tree.
async function withoutForeignKeys(fn) {
    await db.run('PRAGMA foreign_keys = OFF');

    try {
        return await fn();
    } finally {
        await db.run('PRAGMA foreign_keys = ON');
    }
}

// The operation must fail. Returns what Prisma reported, for further checks.
async function rejected(fn, label = 'operation') {
    try {
        await fn();
    } catch (error) {
        return { code: error.code, text: `${error.message} ${JSON.stringify(error.meta || {})}` };
    }

    assert.fail(`${label} was accepted but the database must refuse it`);
}

const refuses = async (fn, pattern, label) => {
    const error = await rejected(fn, label);

    assert.match(error.text, pattern, `${label}: unexpected error text: ${error.text.slice(0, 300)}`);

    return error;
};

// ---- 1. migrations and inventory -----------------------------------------------------------------------

const EXPECTED_TRIGGERS = [
    'trg_doctor_profile_type_insert', 'trg_doctor_profile_type_update', 'trg_nurse_profile_type_insert', 'trg_nurse_profile_type_update',
    'trg_no_delete_employees', 'trg_no_delete_patients', 'trg_no_delete_users', 'trg_no_delete_appointments', 'trg_no_delete_admissions',
    'trg_no_delete_prescriptions', 'trg_no_delete_invoices', 'trg_no_delete_payments', 'trg_no_delete_employment', 'trg_no_delete_documents',
    'trg_no_delete_medical_reports', 'trg_no_delete_patient_documents', 'trg_no_delete_patient_insurance', 'trg_no_delete_insurance_claims',
    'trg_no_delete_preauthorizations', 'trg_no_delete_verifications', 'trg_no_delete_settlements',
    'trg_audit_no_update', 'trg_audit_no_delete', 'trg_doc_access_no_update', 'trg_doc_access_no_delete',
    'trg_claim_events_no_update', 'trg_claim_events_no_delete', 'trg_preauth_events_no_update', 'trg_preauth_events_no_delete',
    'trg_no_delete_critical_flags', 'trg_no_delete_sms', 'trg_no_delete_whatsapp', 'trg_critical_no_reopen', 'trg_critical_identity',
    'trg_docversion_identity', 'trg_docversion_no_unsupersede'
];

const EXPECTED_INDEXES = [
    'uq_admission_one_open_bed', 'uq_admission_one_open_doctor', 'uq_bed_one_open_allocation',
    'uq_doctor_no_double_booking', 'uq_nurse_one_open_ward', 'uq_patient_one_open_admission', 'uq_critical_one_open', 'uq_document_one_successor'
];

const EXPECTED_CHECKS = [
    'ck_rating_1_5', 'ck_batch_qty', 'ck_inventory_qty', 'ck_invoice_amounts', 'ck_line_amounts', 'ck_payment_positive', 'ck_refund_positive',
    'ck_rx_item_positive', 'ck_appt_time_order', 'ck_leave_dates', 'ck_schedule_day', 'ck_rating_range', 'ck_resigned_has_departure',
    'ck_departure_after_joining', 'ck_po_item_one_target', 'ck_stock_one_target', 'ck_line_max_one_source', 'ck_doc_size', 'ck_claim_amounts',
    'ck_preauth_amounts', 'ck_settlement_positive', 'ck_policy_amounts', 'ck_policy_dates', 'ck_reset_token_expiry',
    'ck_critical_resolution', 'ck_sms_attempts', 'ck_whatsapp_attempts', 'ck_doc_version'
];

const EXPECTED_MIGRATIONS = [
    '20261130120000_sqlite_baseline',
    '20261130120100_sqlite_integrity',
    '20261201132000_critical_flags_sms',
    '20261201141500_document_versions',
    '20261210120000_critical_whatsapp',
    '20261210150000_dynamic_document_categories',
    '20261211113500_medicine_pack_bundles',
    '20261214100000_followup_free_days'
];

test('the server start-up check lists exactly the protections this test expects', () => {
    const integrity = require('../src/config/integrity');

    assert.deepEqual([...integrity.TRIGGERS].sort(), [...EXPECTED_TRIGGERS].sort());
    assert.deepEqual([...integrity.PARTIAL_UNIQUE_INDEXES].sort(), [...EXPECTED_INDEXES].sort());
    assert.deepEqual([...integrity.CHECK_CONSTRAINTS].sort(), [...EXPECTED_CHECKS].sort());
});

test('migrations: all of them apply to an empty database and leave nothing pending', async () => {
    for (const migration of EXPECTED_MIGRATIONS) {
        assert.match(db.deployed, new RegExp(migration));
    }
    assert.match(db.deployed, /successfully applied/);

    const rows = await db.query('SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name');

    assert.deepEqual(rows.map(row => row.migration_name), EXPECTED_MIGRATIONS);
    assert.ok(rows.every(row => row.finished_at !== null && row.rolled_back_at === null));

    const again = runPrisma(['migrate', 'deploy', '--schema', db.schemaPath], db.dir, { DATABASE_URL: db.url });

    assert.match(again, /No pending migrations/);
});

test('migrations: they produce exactly the schema in schema.prisma (no drift)', () => {
    const shadow = path.join(db.dir, 'shadow.db');
    const output = runPrisma(['migrate', 'diff', '--from-migrations', path.join(db.dir, 'migrations'), '--to-schema-datamodel', db.schemaPath,
        '--shadow-database-url', `file:${forward(shadow)}`, '--script'], db.dir, { DATABASE_URL: db.url });

    assert.match(output, /This is an empty migration/, `schema and migrations disagree:\n${output.slice(0, 800)}`);
});

test('inventory: every protection exists, and nothing extra, in the migrated database', async () => {
    const tables = await db.query("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_prisma_migrations'");

    assert.equal(tables.length, 83);
    assert.ok(tables.some(table => table.name === 'patient_document_categories'));

    const triggers = (await db.query("SELECT name FROM sqlite_master WHERE type = 'trigger'")).map(row => row.name).sort();

    assert.deepEqual(triggers, [...EXPECTED_TRIGGERS].sort());

    const indexes = (await db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'uq\\_%' ESCAPE '\\' AND sql LIKE '%WHERE%'")).map(row => row.name).sort();

    assert.deepEqual(indexes, [...EXPECTED_INDEXES].sort());

    const checks = tables.flatMap(table => table.sql.match(/CONSTRAINT "ck_[a-z0-9_]+" CHECK/g) || []).map(text => text.match(/"(ck_[^"]+)"/)[1]).sort();

    assert.deepEqual(checks, [...EXPECTED_CHECKS].sort());

    // foreign keys: 188, of which 7 cascade and 181 restrict, all cascading updates (same as PostgreSQL)
    const rules = {};
    let total = 0;

    for (const table of tables) {
        for (const fk of await db.query(`PRAGMA foreign_key_list(${quote(table.name)})`)) {
            total += 1;
            rules[`${fk.on_delete}/${fk.on_update}`] = (rules[`${fk.on_delete}/${fk.on_update}`] || 0) + 1;
        }
    }

    assert.equal(total, 188);
    assert.deepEqual(rules, { 'RESTRICT/CASCADE': 181, 'CASCADE/CASCADE': 7 });

    assert.equal((await db.query('PRAGMA integrity_check'))[0].integrity_check, 'ok');
    assert.equal((await db.query('PRAGMA foreign_key_check')).length, 0);
});

test('connection: foreign keys are enforced on a Prisma connection; recursive triggers must be switched on by the application', async () => {
    assert.equal(num((await db.query('PRAGMA foreign_keys'))[0].foreign_keys), 1, 'Prisma enables foreign keys');

    // a brand-new connection to the same file shows the SQLite defaults
    const { PrismaClient } = require(path.join(db.dir, 'client'));
    const fresh = new PrismaClient({ datasourceUrl: `${db.url}?connection_limit=1`, log: [] });

    try {
        assert.equal(num((await fresh.$queryRawUnsafe('PRAGMA recursive_triggers'))[0].recursive_triggers), 0, 'off by default: the application must turn it on');
        assert.equal(num((await fresh.$queryRawUnsafe('PRAGMA foreign_keys'))[0].foreign_keys), 1);
    } finally {
        await fresh.$disconnect();
    }
});

// ---- 2. CHECK constraints --------------------------------------------------------------------------------

const T = (days, extra = 0) => NOW + days * DAY + extra;

// [constraint, table, valid rows, invalid rows (each with a reason)]
const CHECK_CASES = [
    ['ck_rating_1_5', 'feedback', [{ rating: 1 }, { rating: 5 }], [[{ rating: 0 }, 'zero'], [{ rating: 6 }, 'above five']]],
    ['ck_batch_qty', 'medicine_batches', [{ quantity: 0 }, { quantity: 50 }], [[{ quantity: -1 }, 'negative stock']]],
    ['ck_inventory_qty', 'inventory_items', [{ quantity: 0 }, { quantity: 10 }], [[{ quantity: -1 }, 'negative stock']]],
    ['ck_invoice_amounts', 'invoices',
        [{ subtotal: 100, discount: 0, tax: 0, total: 100, amountPaid: 100 }, { subtotal: 0, total: 0, amountPaid: 0 }, { subtotal: 100, total: 100, amountPaid: 40.5 }],
        [[{ subtotal: 100, total: 100, amountPaid: 100.01 }, 'paid more than the total'], [{ subtotal: -1 }, 'negative subtotal'], [{ discount: -1 }, 'negative discount'],
            [{ tax: -1 }, 'negative tax'], [{ total: -1 }, 'negative total'], [{ amountPaid: -1 }, 'negative paid']]],
    ['ck_line_amounts', 'invoice_lines', [{ quantity: 1, unitPrice: 0, amount: 0 }, { quantity: 3, unitPrice: 10.5, amount: 31.5 }],
        [[{ quantity: 0 }, 'zero quantity'], [{ quantity: -2 }, 'negative quantity'], [{ unitPrice: -1 }, 'negative price'], [{ amount: -1 }, 'negative amount']]],
    ['ck_payment_positive', 'payments', [{ amount: 0.01 }, { amount: 500 }], [[{ amount: 0 }, 'zero'], [{ amount: -5 }, 'negative']]],
    ['ck_refund_positive', 'refunds', [{ amount: 0.01 }, { amount: 500 }], [[{ amount: 0 }, 'zero'], [{ amount: -5 }, 'negative']]],
    ['ck_rx_item_positive', 'prescription_items', [{ durationDays: 1, quantity: 1 }],
        [[{ durationDays: 0 }, 'zero days'], [{ quantity: 0 }, 'zero quantity'], [{ durationDays: -3 }, 'negative days'], [{ quantity: -1 }, 'negative quantity']]],
    ['ck_appt_time_order', 'appointments', [{ scheduledStart: T(1), scheduledEnd: T(1, 900000) }],
        [[{ scheduledStart: T(1), scheduledEnd: T(1) }, 'zero length'], [{ scheduledStart: T(1, 900000), scheduledEnd: T(1) }, 'ends before it starts']]],
    ['ck_leave_dates', 'leave_records', [{ startDate: T(1), endDate: T(1) }, { startDate: T(1), endDate: T(3) }], [[{ startDate: T(3), endDate: T(1) }, 'ends before it starts']]],
    ['ck_schedule_day', 'doctor_schedules', [{ dayOfWeek: 0 }, { dayOfWeek: 6 }], [[{ dayOfWeek: -1 }, 'below range'], [{ dayOfWeek: 7 }, 'above range']]],
    ['ck_rating_range', 'performance_reviews', [{ rating: 0 }, { rating: 4.5 }, { rating: 5 }], [[{ rating: -0.1 }, 'below range'], [{ rating: 5.1 }, 'above range']]],
    ['ck_resigned_has_departure', 'employees',
        [{ status: 'ACTIVE' }, { status: 'RESIGNED', departureDate: T(5), departureReason: 'Moved away', joiningDate: T(0) }],
        [[{ status: 'RESIGNED' }, 'resigned with no date or reason'], [{ status: 'RESIGNED', departureDate: T(5), joiningDate: T(0) }, 'resigned with no reason'],
            [{ status: 'RESIGNED', departureReason: 'x' }, 'resigned with no date']]],
    ['ck_departure_after_joining', 'employees', [{ joiningDate: T(0), departureDate: T(0) }, { joiningDate: T(0), departureDate: T(9) }],
        [[{ joiningDate: T(5), departureDate: T(1), status: 'ACTIVE' }, 'left before joining']]],
    ['ck_po_item_one_target', 'purchase_order_items', [{ medicineId: 'm1' }, { inventoryItemId: 'i1' }],
        [[{ medicineId: 'm1', inventoryItemId: 'i1' }, 'both targets'], [{}, 'no target']]],
    ['ck_stock_one_target', 'stock_movements', [{ medicineBatchId: 'b1' }, { inventoryItemId: 'i1' }],
        [[{ medicineBatchId: 'b1', inventoryItemId: 'i1' }, 'both targets'], [{}, 'no target']]],
    ['ck_line_max_one_source', 'invoice_lines', [{}, { appointmentId: 'a' }, { labOrderItemId: 'l' }, { pharmacySaleId: 'p' }, { bedAllocationId: 'b' }, { ambulanceTripId: 't' }],
        [[{ appointmentId: 'a', labOrderItemId: 'l' }, 'two sources'], [{ pharmacySaleId: 'p', bedAllocationId: 'b' }, 'two sources'],
            [{ appointmentId: 'a', labOrderItemId: 'l', pharmacySaleId: 'p', bedAllocationId: 'b', ambulanceTripId: 't' }, 'five sources']]],
    ['ck_doc_size', 'documents', [{ sizeBytes: 1 }, { sizeBytes: 20971520 }], [[{ sizeBytes: 0 }, 'empty'], [{ sizeBytes: 20971521 }, 'over 20 MB'], [{ sizeBytes: -1 }, 'negative']]],
    ['ck_claim_amounts', 'insurance_claims',
        [{ claimedAmount: 100, amountReceived: 0 }, { claimedAmount: 100, approvedAmount: 80, amountReceived: 80 }, { claimedAmount: 100, approvedAmount: 100, amountReceived: 40 }],
        [[{ claimedAmount: -1, amountReceived: 0 }, 'negative claim'], [{ claimedAmount: 100, amountReceived: -1 }, 'negative received'],
            [{ claimedAmount: 100, approvedAmount: 101, amountReceived: 0 }, 'approved more than claimed'], [{ claimedAmount: 100, approvedAmount: -1, amountReceived: 0 }, 'negative approval'],
            [{ claimedAmount: 100, amountReceived: 50 }, 'received money before any approval'], [{ claimedAmount: 100, approvedAmount: 80, amountReceived: 81 }, 'received more than approved']]],
    ['ck_preauth_amounts', 'insurance_preauthorizations', [{ estimatedCost: 0, requestedAmount: 0 }, { estimatedCost: 5, requestedAmount: 5, approvedAmount: 0 }],
        [[{ estimatedCost: -1, requestedAmount: 0 }, 'negative estimate'], [{ estimatedCost: 0, requestedAmount: -1 }, 'negative request'], [{ estimatedCost: 0, requestedAmount: 0, approvedAmount: -1 }, 'negative approval']]],
    ['ck_settlement_positive', 'insurance_settlements', [{ amount: 0.01 }, { amount: 1000 }], [[{ amount: 0 }, 'zero'], [{ amount: -1 }, 'negative']]],
    ['ck_policy_amounts', 'patient_insurance', [{ sumInsured: 0 }, { sumInsured: 500000, coverageLimit: 100000 }, {}],
        [[{ sumInsured: -1 }, 'negative sum insured'], [{ coverageLimit: -1 }, 'negative coverage limit']]],
    ['ck_policy_dates', 'patient_insurance', [{ validFrom: T(0), validTo: T(0) }, { validFrom: T(0), validTo: T(300) }, { validFrom: T(0) }, { validTo: T(10) }],
        [[{ validFrom: T(10), validTo: T(1) }, 'ends before it starts']]],
    ['ck_reset_token_expiry', 'password_reset_tokens', [{ createdAt: T(0), expiresAt: T(0, 1800000) }],
        [[{ createdAt: T(0), expiresAt: T(0) }, 'expires the moment it is created'], [{ createdAt: T(0, 1800000), expiresAt: T(0) }, 'expired before it was created']]],
    ['ck_critical_resolution', 'patient_critical_flags', [{ resolvedAt: null, resolvedById: null }, { resolvedAt: T(0), resolvedById: 'resolver' }],
        [[{ resolvedAt: T(0), resolvedById: null }, 'resolved with nobody recorded as resolving it'], [{ resolvedAt: null, resolvedById: 'resolver' }, 'a resolver without a resolved time']]],
    ['ck_doc_version', 'patient_documents', [{ version: 1 }, { version: 7 }], [[{ version: 0 }, 'version zero'], [{ version: -3 }, 'negative version']]],
    ['ck_sms_attempts', 'sms_deliveries', [{ attempts: 0 }, { attempts: 20 }], [[{ attempts: -1 }, 'negative attempts'], [{ attempts: 21 }, 'more than twenty attempts']]],
    ['ck_whatsapp_attempts', 'whatsapp_deliveries', [{ attempts: 0 }, { attempts: 20 }], [[{ attempts: -1 }, 'negative attempts'], [{ attempts: 21 }, 'more than twenty attempts']]]
];

test('check cases cover all 28 constraints', () => {
    assert.deepEqual(CHECK_CASES.map(item => item[0]).sort(), [...EXPECTED_CHECKS].sort());
});

for (const [name, table, valid, invalid] of CHECK_CASES) {
    test(`CHECK ${name} on ${table}: valid rows are accepted, invalid rows are refused`, async () => {
        await withoutForeignKeys(async () => {
            for (const overrides of valid) await insert(table, overrides);

            for (const [overrides, why] of invalid) {
                const before = await count(table);

                await refuses(() => insert(table, overrides), new RegExp(`CHECK constraint failed(: ${name})?`), `${name}: ${why}`);
                assert.equal(await count(table), before, `${name}: the refused row (${why}) must not be stored`);
            }
        });
    });
}

test('CHECK also guards UPDATE, not just INSERT', async () => {
    await withoutForeignKeys(async () => {
        const payment = await insert('payments', { amount: 10 });

        await refuses(() => db.run('UPDATE payments SET amount = 0 WHERE id = ?', payment.id), /CHECK constraint failed/, 'update to zero');
        await refuses(() => db.run('UPDATE payments SET amount = -1 WHERE id = ?', payment.id), /CHECK constraint failed/, 'update to negative');

        assert.equal(num((await db.query('SELECT amount FROM payments WHERE id = ?', payment.id))[0].amount), 10, 'the original value stays');

        await db.run('UPDATE payments SET amount = 12.5 WHERE id = ?', payment.id);
        assert.equal(num((await db.query('SELECT amount FROM payments WHERE id = ?', payment.id))[0].amount), 12.5);
    });
});

test('CHECK money rule: floating-point sums are normalised by Prisma and so do not trip the invoice check, while a real overpayment is refused', async () => {
    await withoutForeignKeys(async () => {
        assert.notEqual(0.1 + 0.2, 0.3, 'the classic floating-point sum: 0.30000000000000004');

        // Prisma hands numbers to SQLite at about 15 significant digits, so this is stored as exactly 0.3
        const row = await insert('invoices', { subtotal: 0.3, total: 0.3, amountPaid: 0.1 + 0.2 });
        const stored = (await db.query('SELECT amountPaid = 0.3 AS exact, amountPaid <= total AS ok FROM invoices WHERE id = ?', row.id))[0];

        assert.equal(num(stored.exact), 1, 'stored as the nearest double to 0.3');
        assert.equal(num(stored.ok), 1);

        // other classic cases
        await insert('invoices', { subtotal: 0.8, total: 0.8, amountPaid: 0.1 + 0.7 });
        await insert('invoices', { subtotal: 1.1, total: 1.1, amountPaid: 0.7 + 0.4 });
        await insert('invoices', { subtotal: 4.35, total: 4.35, amountPaid: 4.35 });

        // a genuine overpayment, even by one paisa, is still refused
        await refuses(() => insert('invoices', { subtotal: 0.3, total: 0.3, amountPaid: 0.31 }), /CHECK constraint failed/, 'overpayment by 0.01');
        await refuses(() => insert('invoices', { subtotal: 100, total: 100, amountPaid: 100.01 }), /CHECK constraint failed/, 'overpayment by 0.01');
    });
});

test('money through Prisma Client: Decimal values round-trip, sums are exact to the paisa, and an overpayment is refused', async () => {
    const { prisma } = db;
    const patient = await prisma.patient.create({ data: { uhid: uniq('UH'), firstName: 'M', lastName: 'N' } });
    const invoice = await prisma.invoice.create({ data: { invoiceNumber: uniq('INV'), patientId: patient.id, subtotal: 0.3, total: 0.3, amountPaid: 0.1 + 0.2 } });

    assert.equal(String(invoice.amountPaid), '0.3');
    assert.equal(String(invoice.total), '0.3');

    // many small payments added up as whole paise match the total exactly
    const cents = Array.from({ length: 10 }, () => 10).reduce((sum, value) => sum + value, 0); // ten payments of 0.10
    const big = await prisma.invoice.create({ data: { invoiceNumber: uniq('INV'), patientId: patient.id, subtotal: 1, total: 1, amountPaid: cents / 100 } });

    assert.equal(String(big.amountPaid), '1');

    const overpaid = await rejected(() => prisma.invoice.create({ data: { invoiceNumber: uniq('INV'), patientId: patient.id, subtotal: 1, total: 1, amountPaid: 1.01 } }), 'overpaid invoice');

    assert.match(overpaid.text, /CHECK constraint failed|ck_invoice_amounts/);
});

// ---- 3. partial unique indexes ----------------------------------------------------------------------------

const UNIQUE = /UNIQUE constraint failed/;

test('index uq_bed_one_open_allocation and uq_admission_one_open_bed: a bed holds one open admission, an admission one open bed', async () => {
    await withoutForeignKeys(async () => {
        const bed = uniq('bed');
        const admission = uniq('adm');

        await insert('bed_allocations', { bedId: bed, admissionId: admission });
        await refuses(() => insert('bed_allocations', { bedId: bed, admissionId: uniq('adm') }), UNIQUE, 'second open stay in the same bed');
        await refuses(() => insert('bed_allocations', { bedId: uniq('bed'), admissionId: admission }), UNIQUE, 'second open bed for the same admission');

        // closed history does not count, and a closed row frees the bed
        await insert('bed_allocations', { bedId: bed, admissionId: uniq('adm'), toAt: NOW });
        await insert('bed_allocations', { bedId: bed, admissionId: uniq('adm'), toAt: NOW });
        await db.run('UPDATE bed_allocations SET toAt = ? WHERE bedId = ? AND toAt IS NULL', NOW, bed);
        await insert('bed_allocations', { bedId: bed, admissionId: uniq('adm') });
    });
});

test('index uq_nurse_one_open_ward: a nurse has one open ward assignment at a time (in any ward)', async () => {
    await withoutForeignKeys(async () => {
        const nurse = uniq('nurse');

        await insert('nurse_ward_assignments', { nurseId: nurse, wardId: 'ward-a', fromDate: NOW });
        await refuses(() => insert('nurse_ward_assignments', { nurseId: nurse, wardId: 'ward-b', fromDate: NOW }), UNIQUE, 'second open ward for the same nurse');
        await insert('nurse_ward_assignments', { nurseId: uniq('nurse'), wardId: 'ward-a', fromDate: NOW });
        await insert('nurse_ward_assignments', { nurseId: nurse, wardId: 'ward-c', fromDate: NOW - DAY, toDate: NOW }); // ended history is unlimited

        await db.run('UPDATE nurse_ward_assignments SET toDate = ? WHERE nurseId = ? AND toDate IS NULL', NOW, nurse);
        await insert('nurse_ward_assignments', { nurseId: nurse, wardId: 'ward-b', fromDate: NOW });
    });
});

test('index uq_critical_one_open: one open critical flag per admission; resolved flags are history', async () => {
    await withoutForeignKeys(async () => {
        const admission = uniq('adm');

        await insert('patient_critical_flags', { admissionId: admission });
        await refuses(() => insert('patient_critical_flags', { admissionId: admission }), UNIQUE, 'second open flag for the admission');
        await insert('patient_critical_flags', { admissionId: uniq('adm') });

        await db.run("UPDATE patient_critical_flags SET resolvedAt = ?, resolvedById = 'resolver' WHERE admissionId = ?", NOW, admission);
        await insert('patient_critical_flags', { admissionId: admission });
    });
});

test('triggers on critical flags: a resolved flag is frozen, and who/which admission/when can never change', async () => {
    await withoutForeignKeys(async () => {
        const flag = await insert('patient_critical_flags', { admissionId: uniq('adm') });

        await refuses(() => db.run("UPDATE patient_critical_flags SET patientId = 'someone-else' WHERE id = ?", flag.id), /cannot be changed/, 'change the patient');
        await refuses(() => db.run("UPDATE patient_critical_flags SET admissionId = 'other' WHERE id = ?", flag.id), /cannot be changed/, 'change the admission');
        await refuses(() => db.run("UPDATE patient_critical_flags SET markedById = 'other' WHERE id = ?", flag.id), /cannot be changed/, 'change who marked it');
        await db.run("UPDATE patient_critical_flags SET condition = 'Updated condition' WHERE id = ?", flag.id); // an open flag's condition may be updated
        await db.run("UPDATE patient_critical_flags SET resolvedAt = ?, resolvedById = 'resolver' WHERE id = ?", NOW, flag.id);
        await refuses(() => db.run("UPDATE patient_critical_flags SET condition = 'Edited later' WHERE id = ?", flag.id), /resolved critical flag cannot be changed/, 'edit a resolved flag');
        await refuses(() => db.run('UPDATE patient_critical_flags SET resolvedAt = NULL, resolvedById = NULL WHERE id = ?', flag.id), /resolved critical flag cannot be changed/, 'reopen a resolved flag');
    });
});

test('index uq_document_one_successor: a document can be replaced only once; triggers freeze identity and the old version', async () => {
    await withoutForeignKeys(async () => {
        const original = uniq('doc');
        const first = await insert('patient_documents', { documentId: original });

        await insert('patient_documents', { documentId: uniq('doc'), version: 2, replacesDocumentId: original });
        await refuses(() => insert('patient_documents', { documentId: uniq('doc'), version: 2, replacesDocumentId: original }), UNIQUE, 'a second replacement of the same document');
        await insert('patient_documents', { documentId: uniq('doc') });
        await insert('patient_documents', { documentId: uniq('doc') }); // many originals: replacesDocumentId is empty

        await refuses(() => db.run('UPDATE patient_documents SET version = 5 WHERE id = ?', first.id), /cannot be changed/, 'change the version');
        await refuses(() => db.run("UPDATE patient_documents SET patientId = 'other' WHERE id = ?", first.id), /cannot be changed/, 'change the patient');
        await refuses(() => db.run("UPDATE patient_documents SET replacesDocumentId = 'x' WHERE id = ?", first.id), /cannot be changed/, 'change what it replaces');
        await db.run("UPDATE patient_documents SET title = 'Renamed' WHERE id = ?", first.id); // ordinary edits still work

        await db.run('UPDATE patient_documents SET supersededAt = ? WHERE id = ?', NOW, first.id);
        await refuses(() => db.run('UPDATE patient_documents SET supersededAt = NULL WHERE id = ?', first.id), /cannot be made current again/, 'un-supersede');
        await refuses(() => db.run('UPDATE patient_documents SET supersededAt = ? WHERE id = ?', NOW + DAY, first.id), /cannot be made current again/, 'change when it was superseded');
    });
});

test('index uq_admission_one_open_doctor: one current doctor assignment per admission; rows without an admission are not limited', async () => {
    await withoutForeignKeys(async () => {
        const admission = uniq('adm');

        await insert('patient_doctor_assignments', { admissionId: admission });
        await refuses(() => insert('patient_doctor_assignments', { admissionId: admission }), UNIQUE, 'second open doctor for the admission');
        await insert('patient_doctor_assignments', { admissionId: admission, toAt: NOW });
        await insert('patient_doctor_assignments', { admissionId: uniq('adm') });
        await insert('patient_doctor_assignments', { admissionId: null });
        await insert('patient_doctor_assignments', { admissionId: null });
    });
});

test('index uq_doctor_no_double_booking: one active appointment per doctor and start time', async () => {
    await withoutForeignKeys(async () => {
        const doctor = uniq('doctor');
        const start = T(2);
        const slot = status => ({ doctorId: doctor, scheduledStart: start, scheduledEnd: start + 900000, status });

        const first = await insert('appointments', slot('SCHEDULED'));

        await refuses(() => insert('appointments', slot('SCHEDULED')), UNIQUE, 'same doctor, same start');
        await refuses(() => insert('appointments', slot('CHECKED_IN')), UNIQUE, 'any active status counts');
        await insert('appointments', { ...slot('SCHEDULED'), doctorId: uniq('doctor') });          // another doctor
        await insert('appointments', { ...slot('SCHEDULED'), scheduledStart: start + 900000, scheduledEnd: start + 1800000 }); // another time

        // cancelled, moved and no-show appointments do not block the slot
        for (const status of ['CANCELLED', 'RESCHEDULED', 'NO_SHOW']) await insert('appointments', slot(status));

        await db.run("UPDATE appointments SET status = 'CANCELLED' WHERE id = ?", first.id);
        await insert('appointments', slot('SCHEDULED')); // the freed slot can be booked again
        await refuses(() => db.run("UPDATE appointments SET status = 'SCHEDULED' WHERE id = ?", first.id), UNIQUE, 'reviving a cancelled appointment onto a taken slot');
    });
});

test('index uq_patient_one_open_admission: one open admission per patient (admitted or under treatment)', async () => {
    await withoutForeignKeys(async () => {
        const patient = uniq('patient');

        await insert('admissions', { patientId: patient, status: 'ADMITTED' });
        await refuses(() => insert('admissions', { patientId: patient, status: 'ADMITTED' }), UNIQUE, 'second admitted');
        await refuses(() => insert('admissions', { patientId: patient, status: 'UNDER_TREATMENT' }), UNIQUE, 'second, under treatment');

        for (const status of ['DISCHARGED', 'TRANSFERRED_OUT', 'LEFT_AGAINST_ADVICE', 'DECEASED']) await insert('admissions', { patientId: patient, status });

        await insert('admissions', { patientId: uniq('patient'), status: 'ADMITTED' }); // other patients are free
        await db.run("UPDATE admissions SET status = 'DISCHARGED' WHERE patientId = ? AND status = 'ADMITTED'", patient);
        await insert('admissions', { patientId: patient, status: 'ADMITTED' });            // readmission after discharge
    });
});

// ---- 4. delete protection ------------------------------------------------------------------------------------

const PROTECTED_FROM_DELETE = [
    'employees', 'patients', 'user_accounts', 'appointments', 'admissions', 'prescriptions', 'invoices', 'payments', 'employment_history',
    'documents', 'medical_reports', 'patient_documents', 'patient_insurance', 'insurance_claims', 'insurance_preauthorizations',
    'insurance_verifications', 'insurance_settlements', 'patient_critical_flags', 'sms_deliveries', 'whatsapp_deliveries'
];

const FIXTURE_OVERRIDES = { appointments: { scheduledStart: T(30), scheduledEnd: T(30, 900000) } };

test('delete protection covers all 20 protected tables', () => {
    assert.equal(PROTECTED_FROM_DELETE.length, 20);
});

for (const table of PROTECTED_FROM_DELETE) {
    test(`delete protection on ${table}: a record cannot be deleted, but can still be changed`, async () => {
        await withoutForeignKeys(async () => {
            const row = await insert(table, FIXTURE_OVERRIDES[table]);
            const message = new RegExp(`Records in ${table} cannot be deleted\\. Archive or change the status instead\\.`);

            await refuses(() => db.run(`DELETE FROM ${quote(table)} WHERE id = ?`, row.id), message, `delete one ${table} row`);
            await refuses(() => db.run(`DELETE FROM ${quote(table)}`), message, `delete every ${table} row`);

            assert.equal(await count(table, 'id = ?', row.id), 1, 'the row is still there');

            // protection is delete-only: ordinary updates still work (this is how records are archived)
            await db.run(`UPDATE ${quote(table)} SET id = id WHERE id = ?`, row.id);
            assert.equal(await count(table, 'id = ?', row.id), 1);
        });
    });
}

test('delete protection is not over-broad: unprotected tables can still be deleted from', async () => {
    await withoutForeignKeys(async () => {
        for (const table of ['refresh_tokens', 'notifications', 'password_reset_tokens', 'feedback']) {
            const row = await insert(table, table === 'password_reset_tokens' ? { createdAt: T(0), expiresAt: T(0, 1000) } : table === 'feedback' ? { rating: 3 } : {});
            const key = table === 'feedback' ? 'id' : 'id';

            await db.run(`DELETE FROM ${quote(table)} WHERE ${key} = ?`, row.id);
            assert.equal(await count(table, 'id = ?', row.id), 0, `${table} rows can be deleted`);
        }
    });
});

test('delete protection also stops an INSERT OR REPLACE from silently replacing (deleting) a protected row', async () => {
    await withoutForeignKeys(async () => {
        const patient = await insert('patients');

        await refuses(
            () => db.run('INSERT OR REPLACE INTO patients (id, uhid, firstName, lastName, updatedAt) VALUES (?, ?, ?, ?, ?)', patient.id, uniq('uhid'), 'Replaced', 'Row', NOW),
            /cannot be deleted/, 'replace of a protected row'
        );

        assert.equal((await db.query('SELECT firstName FROM patients WHERE id = ?', patient.id))[0].firstName, patient.firstName, 'the original row is unchanged');
    });
});

test('known SQLite behaviour: with recursive_triggers OFF (the default) INSERT OR REPLACE bypasses delete protection, so the application must keep it ON', async () => {
    await withoutForeignKeys(async () => {
        await db.run('PRAGMA recursive_triggers = OFF');

        try {
            const patient = await insert('patients');

            await db.run('INSERT OR REPLACE INTO patients (id, uhid, firstName, lastName, updatedAt) VALUES (?, ?, ?, ?, ?)', patient.id, uniq('uhid'), 'Replaced', 'Row', NOW);
            assert.equal((await db.query('SELECT firstName FROM patients WHERE id = ?', patient.id))[0].firstName, 'Replaced', 'the gap that the setting closes');
        } finally {
            await db.run('PRAGMA recursive_triggers = ON');
        }
    });
});

// ---- 5. append-only logs -------------------------------------------------------------------------------------------

const APPEND_ONLY = ['audit_logs', 'document_access_logs', 'insurance_claim_events', 'insurance_preauth_events'];

for (const table of APPEND_ONLY) {
    test(`append-only ${table}: rows can be added, never edited or deleted`, async () => {
        await withoutForeignKeys(async () => {
            const row = await insert(table);
            const message = new RegExp(`The ${table} table is append-only\\.`);
            const snapshot = JSON.stringify(await db.query(`SELECT * FROM ${quote(table)} WHERE id = ?`, row.id));

            await refuses(() => db.run(`UPDATE ${quote(table)} SET action = 'tampered' WHERE id = ?`.replace('action', table.includes('events') ? 'status' : 'action'), row.id), message, 'edit');
            await refuses(() => db.run(`UPDATE ${quote(table)} SET id = id WHERE id = ?`, row.id), message, 'even a no-change update');
            await refuses(() => db.run(`UPDATE ${quote(table)} SET id = id`), message, 'update of every row');
            await refuses(() => db.run(`DELETE FROM ${quote(table)} WHERE id = ?`, row.id), message, 'delete one');
            await refuses(() => db.run(`DELETE FROM ${quote(table)}`), message, 'delete all');

            assert.equal(JSON.stringify(await db.query(`SELECT * FROM ${quote(table)} WHERE id = ?`, row.id)), snapshot, 'the row is byte-for-byte unchanged');

            await insert(table); // adding is still fine
        });
    });
}

// ---- 6. doctor and nurse profile rules -------------------------------------------------------------------------------

test('profile rules: a doctor profile needs a DOCTOR employee and a nurse profile a NURSE employee', async () => {
    const doctor = await insert('employees', { type: 'DOCTOR' });
    const nurse = await insert('employees', { type: 'NURSE' });
    const clerk = await insert('employees', { type: 'RECEPTIONIST' });

    await refuses(() => insert('doctor_profiles', { employeeId: nurse.id }), /Employee is not a doctor/, 'doctor profile for a nurse');
    await refuses(() => insert('doctor_profiles', { employeeId: clerk.id }), /Employee is not a doctor/, 'doctor profile for a receptionist');
    await refuses(() => insert('nurse_profiles', { employeeId: doctor.id }), /Employee is not a nurse/, 'nurse profile for a doctor');
    await refuses(() => insert('nurse_profiles', { employeeId: clerk.id }), /Employee is not a nurse/, 'nurse profile for a receptionist');
    assert.equal(await count('doctor_profiles', 'employeeId IN (?, ?)', nurse.id, clerk.id), 0);

    await insert('doctor_profiles', { employeeId: doctor.id });
    await insert('nurse_profiles', { employeeId: nurse.id });
});

test('profile rules also apply to UPDATE: a profile cannot be edited after its employee stopped being that type', async () => {
    const doctor = await insert('employees', { type: 'DOCTOR' });
    const nurse = await insert('employees', { type: 'NURSE' });

    await insert('doctor_profiles', { employeeId: doctor.id });
    await insert('nurse_profiles', { employeeId: nurse.id });

    await db.run("UPDATE doctor_profiles SET experienceYears = 5 WHERE employeeId = ?", doctor.id); // fine while the type matches
    await db.run("UPDATE employees SET type = 'NURSE' WHERE id = ?", doctor.id);                    // employees can change type
    await db.run("UPDATE employees SET type = 'DOCTOR' WHERE id = ?", nurse.id);

    await refuses(() => db.run('UPDATE doctor_profiles SET experienceYears = 6 WHERE employeeId = ?', doctor.id), /Employee is not a doctor/, 'edit doctor profile');
    await refuses(() => db.run('UPDATE nurse_profiles SET experienceYears = 6 WHERE employeeId = ?', nurse.id), /Employee is not a nurse/, 'edit nurse profile');
});

test('profile rules: an unknown employee passes the trigger (as in PostgreSQL) and is stopped by the foreign key instead', async () => {
    await withoutForeignKeys(async () => { await insert('doctor_profiles', { employeeId: uniq('ghost') }); });
    await refuses(() => insert('doctor_profiles', { employeeId: uniq('ghost') }), /FOREIGN KEY constraint failed/, 'unknown employee with foreign keys on');
});

// ---- 7. foreign keys ----------------------------------------------------------------------------------------------------

test('foreign keys: a child row cannot point at a missing parent', async () => {
    await refuses(() => insert('refresh_tokens', { userId: uniq('no-such-user') }), /FOREIGN KEY constraint failed/, 'refresh token for a missing user');
    await refuses(() => insert('user_accounts', { roleId: uniq('no-such-role') }), /FOREIGN KEY constraint failed/, 'user with a missing role');
});

test('foreign keys RESTRICT: a parent with children cannot be deleted, and nothing changes', async () => {
    const { prisma } = db;
    const role = await prisma.role.create({ data: { key: 'DOCTOR', name: 'Doctor' } });

    await insert('user_accounts', { roleId: role.id });

    const error = await rejected(() => prisma.role.delete({ where: { id: role.id } }), 'delete a role that users hold');

    assert.equal(error.code, 'P2003');
    assert.equal(await count('roles', 'id = ?', role.id), 1);
    await refuses(() => db.run('DELETE FROM roles WHERE id = ?', role.id), /FOREIGN KEY constraint failed/, 'raw delete of the same role');
});

test('foreign keys CASCADE: the 7 cascading links remove their children (and only those)', async () => {
    const { prisma } = db;
    const role = await prisma.role.create({ data: { key: 'NURSE', name: 'Nurse' } });
    const keep = await prisma.permission.create({ data: { key: uniq('perm'), module: 'm' } });
    const other = await prisma.permission.create({ data: { key: uniq('perm'), module: 'm' } });

    await prisma.rolePermission.createMany({ data: [{ roleId: role.id, permissionId: keep.id }, { roleId: role.id, permissionId: other.id }] });

    await prisma.role.delete({ where: { id: role.id } });
    assert.equal(await count('role_permissions', 'roleId = ?', role.id), 0, 'role_permissions.roleId cascades');
    assert.equal(await count('permissions', 'id IN (?, ?)', keep.id, other.id), 2, 'the permissions themselves stay');

    const role2 = await prisma.role.create({ data: { key: 'RECEPTIONIST', name: 'Receptionist' } });

    await prisma.rolePermission.create({ data: { roleId: role2.id, permissionId: keep.id } });
    await prisma.permission.delete({ where: { id: keep.id } });
    assert.equal(await count('role_permissions', 'permissionId = ?', keep.id), 0, 'role_permissions.permissionId cascades');
    assert.equal(await count('roles', 'id = ?', role2.id), 1);

    const roleU = await prisma.role.create({ data: { key: 'ACCOUNTANT', name: 'Accountant' } });
    const user = await insert('user_accounts', { roleId: roleU.id });
    const notification = await insert('notifications');

    await insert('notification_recipients', { notificationId: notification.id, userId: user.id });
    await db.run('DELETE FROM notifications WHERE id = ?', notification.id);
    assert.equal(await count('notification_recipients', 'notificationId = ?', notification.id), 0, 'notification_recipients.notificationId cascades');
    assert.equal(await count('user_accounts', 'id = ?', user.id), 1, 'the user stays');
});

test('foreign keys ON UPDATE CASCADE: changing a parent key moves its children with it', async () => {
    const role = await db.prisma.role.create({ data: { key: 'LAB_TECHNICIAN', name: 'Lab' } });
    const permission = await db.prisma.permission.create({ data: { key: uniq('perm'), module: 'm' } });
    const user = await insert('user_accounts', { roleId: role.id });

    await db.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });

    const newId = uniq('renamed-role');

    await db.run('UPDATE roles SET id = ? WHERE id = ?', newId, role.id);
    assert.equal((await db.query('SELECT roleId FROM user_accounts WHERE id = ?', user.id))[0].roleId, newId);
    assert.equal(await count('role_permissions', 'roleId = ?', newId), 1);
});

// ---- 8. end to end through Prisma Client ----------------------------------------------------------------------------------

test('Prisma Client: protected records cannot be deleted through the ORM either', async () => {
    const { prisma } = db;
    const patient = await prisma.patient.create({ data: { uhid: uniq('UH'), firstName: 'Asha', lastName: 'Rao', gender: 'FEMALE', dateOfBirth: new Date('1990-04-02T00:00:00Z') } });

    // Prisma reports a trigger refusal as P2003 ("foreign key"): the code is misleading, so the application must not
    // read P2003 as a real foreign-key problem on delete paths. Raw queries (P2010) carry the original message.
    assert.equal((await rejected(() => prisma.patient.delete({ where: { id: patient.id } }), 'patient.delete')).code, 'P2003');
    assert.equal((await rejected(() => prisma.patient.deleteMany({ where: { id: patient.id } }), 'patient.deleteMany')).code, 'P2003');
    assert.equal(await prisma.patient.count({ where: { id: patient.id } }), 1);

    const archived = await prisma.patient.update({ where: { id: patient.id }, data: { archivedAt: new Date() } });

    assert.ok(archived.archivedAt instanceof Date, 'archiving (an update) still works');

    const raw = await rejected(() => prisma.$executeRawUnsafe('DELETE FROM patients WHERE id = ?', patient.id), 'raw delete');

    assert.equal(raw.code, 'P2010');
    assert.match(raw.text, /Records in patients cannot be deleted/);
});

test('Prisma Client: the audit log is append-only', async () => {
    const { prisma } = db;
    const entry = await prisma.auditLog.create({ data: { action: 'LOGIN', entityType: 'UserAccount', summary: 'Signed in' } });

    await prisma.auditLog.createMany({ data: [{ action: 'A', entityType: 'X' }, { action: 'B', entityType: 'X' }] });

    for (const [label, fn] of [
        ['update', () => prisma.auditLog.update({ where: { id: entry.id }, data: { summary: 'edited' } })],
        ['updateMany', () => prisma.auditLog.updateMany({ data: { summary: 'edited' } })],
        ['delete', () => prisma.auditLog.delete({ where: { id: entry.id } })],
        ['deleteMany', () => prisma.auditLog.deleteMany({})],
        ['upsert (update branch)', () => prisma.auditLog.upsert({ where: { id: entry.id }, update: { summary: 'edited' }, create: { action: 'Z', entityType: 'Z' } })]
    ]) {
        await rejected(fn, `auditLog.${label}`);
    }

    assert.equal((await prisma.auditLog.findUnique({ where: { id: entry.id } })).summary, 'Signed in', 'unchanged');
    assert.ok((await prisma.auditLog.count()) >= 3);
});

test('Prisma Client: a refused statement rolls the whole transaction back', async () => {
    const { prisma } = db;
    const doomed = await prisma.patient.create({ data: { uhid: uniq('UH'), firstName: 'Doomed', lastName: 'Row' } });
    const marker = uniq('UH-ROLLBACK');

    await rejected(() => prisma.$transaction(async tx => {
        await tx.patient.create({ data: { uhid: marker, firstName: 'Should', lastName: 'Vanish' } });
        await tx.patient.delete({ where: { id: doomed.id } }); // refused by the trigger
    }), 'transaction that deletes a protected row');

    assert.equal(await prisma.patient.count({ where: { uhid: marker } }), 0, 'the earlier insert in the same transaction was undone');
    assert.equal(await prisma.patient.count({ where: { id: doomed.id } }), 1);
});

test('Prisma Client: a partial unique index violation is reported as P2002 with the real fields', async () => {
    const { prisma } = db;
    const employee = await prisma.employee.create({ data: { employeeCode: uniq('E'), type: 'DOCTOR', firstName: 'D', lastName: 'R', email: `${uniq('d')}@x.test`, phone: '1', joiningDate: new Date('2026-01-01T00:00:00Z') } });

    await prisma.doctorProfile.create({ data: { employeeId: employee.id, specialization: 'General', medicalRegistrationNumber: uniq('MR') } });

    const patient = await prisma.patient.create({ data: { uhid: uniq('UH'), firstName: 'P', lastName: 'Q' } });
    const admit = () => prisma.admission.create({ data: { admissionNumber: uniq('ADM'), patientId: patient.id, admittingDoctorId: employee.id } });

    await admit();

    const error = await rejected(admit, 'second open admission for one patient');

    assert.equal(error.code, 'P2002');
    assert.match(error.text, /patientId/);
});

test('Prisma Client: one nurse cannot hold two OPEN ward assignments (the database allows only one at a time)', async () => {
    const { prisma } = db;
    const employee = await prisma.employee.create({ data: { employeeCode: uniq('E'), type: 'NURSE', firstName: 'N', lastName: 'U', email: `${uniq('n')}@x.test`, phone: '1', joiningDate: new Date('2026-01-01T00:00:00Z') } });

    await prisma.nurseProfile.create({ data: { employeeId: employee.id } });

    const wardA = await prisma.ward.create({ data: { code: uniq('WA'), name: uniq('Ward A'), type: 'GENERAL' } });
    const wardB = await prisma.ward.create({ data: { code: uniq('WB'), name: uniq('Ward B'), type: 'GENERAL' } });
    const assign = ward => prisma.nurseWardAssignment.create({ data: { nurseId: employee.id, wardId: ward.id, fromDate: new Date('2026-11-01T00:00:00Z') } });

    await assign(wardA);

    // This is how the PostgreSQL database already behaved (migration 2). The application code written for
    // multi-ward assignments will have to either respect it or the rule must be revisited deliberately.
    assert.equal((await rejected(() => assign(wardB), 'second open ward')).code, 'P2002');
});

test('Prisma Client: Json list columns, enums, dates and decimals round-trip', async () => {
    const { prisma } = db;
    const nurse = await prisma.employee.create({ data: { employeeCode: uniq('E'), type: 'NURSE', firstName: 'N', lastName: 'U', email: `${uniq('n')}@x.test`, phone: '1', joiningDate: new Date('2026-01-01T00:00:00Z') } });
    const profile = await prisma.nurseProfile.create({ data: { employeeId: nurse.id, availableShifts: ['MORNING', 'NIGHT'] } });

    assert.deepEqual(profile.availableShifts, ['MORNING', 'NIGHT']);
    assert.equal((await prisma.nurseProfile.create({ data: { employeeId: (await prisma.employee.create({ data: { employeeCode: uniq('E'), type: 'NURSE', firstName: 'N', lastName: 'V', email: `${uniq('n')}@x.test`, phone: '1', joiningDate: new Date('2026-01-01T00:00:00Z') } })).id } })).availableShifts, null, 'no list stored means null');

    const patient = await prisma.patient.create({ data: { uhid: uniq('UH'), firstName: 'P', lastName: 'Q', dateOfBirth: new Date('1990-04-02T00:00:00Z') } });
    const vitals = await prisma.vitalSign.create({ data: { patientId: patient.id, temperatureC: 38.6, flags: ['FEVER', 'HIGH_PULSE'] } });
    const reread = await prisma.vitalSign.findUnique({ where: { id: vitals.id } });

    assert.deepEqual(reread.flags, ['FEVER', 'HIGH_PULSE']);
    assert.equal(Number(reread.temperatureC), 38.6);
    assert.equal((await prisma.patient.findUnique({ where: { id: patient.id } })).dateOfBirth.toISOString(), '1990-04-02T00:00:00.000Z');

    // how the values really sit in the file
    const stored = (await db.query('SELECT typeof(dateOfBirth) AS d, typeof(createdAt) AS c, gender FROM patients WHERE id = ?', patient.id))[0];

    assert.equal(stored.d, 'integer', 'Prisma stores dates as integer milliseconds');
    assert.equal(stored.c, 'integer');
    assert.equal(stored.gender, 'UNDISCLOSED', 'enums are plain text; the database itself does not limit their values');
});

test('raw inserts store dates as integers, the same as Prisma, but a column DEFAULT would be TEXT (so Prisma-bypassing code must always supply dates)', async () => {
    await withoutForeignKeys(async () => {
        const row = await insert('password_reset_tokens', { createdAt: T(0), expiresAt: T(0, 1000) });
        const typed = (await db.query('SELECT typeof(createdAt) AS c, typeof(expiresAt) AS e FROM password_reset_tokens WHERE id = ?', row.id))[0];

        assert.equal(typed.c, 'integer');
        assert.equal(typed.e, 'integer');

        // a row that leaves createdAt to the column default gets TEXT, which never compares as "before" an integer:
        const defaulted = await insert('refresh_tokens', { expiresAt: T(1) });
        const text = (await db.query('SELECT typeof(createdAt) AS c FROM refresh_tokens WHERE id = ?', defaulted.id))[0];

        assert.equal(text.c, 'text');
    });
});

test('journal mode: switching to WAL keeps every protection working', async () => {
    const mode = await db.query('PRAGMA journal_mode = WAL');

    assert.equal(String(mode[0].journal_mode).toLowerCase(), 'wal');

    await withoutForeignKeys(async () => {
        const patient = await insert('patients');

        await refuses(() => db.run('DELETE FROM patients WHERE id = ?', patient.id), /cannot be deleted/, 'delete in WAL mode');
        await refuses(() => insert('payments', { amount: 0 }), /CHECK constraint failed/, 'check in WAL mode');
    });

    // (foreign_key_check is not asserted here: earlier tests deliberately inserted rows with foreign keys off)
    assert.equal((await db.query('PRAGMA integrity_check'))[0].integrity_check, 'ok');
});

test('the test suite never touched a real database: only its own temporary file changed', () => {
    const os = require('node:os');

    assert.ok(db.dir.startsWith(os.tmpdir()), 'the temporary database lives in the temp folder');

    // the real database (if it exists) must be exactly as it was when this file started
    for (const [file, before] of realDatabases) {
        const now = fs.existsSync(file) ? fs.statSync(file) : null;

        assert.equal(now ? now.mtimeMs : null, before ? before.mtimeMs : null, `${file} was modified by the tests`);
        assert.equal(now ? now.size : null, before ? before.size : null, `${file} changed size during the tests`);
    }
});
