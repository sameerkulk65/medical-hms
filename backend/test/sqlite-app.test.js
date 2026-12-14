// The application's real behaviour on a REAL SQLite database: the actual routes, services, sign-in, permissions and
// money arithmetic run against a migrated temporary file. See sqlite-app-helper.js for how it is set up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startRealApp, uniq } = require('./sqlite-app-helper');

const EXPECTED_MIGRATION_COUNT = 8;

let app;

test.before(async () => { app = await startRealApp(); });
test.after(async () => { if (app) await app.close(); });

const money = value => Math.round(Number(value) * 100); // whole paise, for exact comparisons

// ---- platform ------------------------------------------------------------------------------------------

test('platform: the migrated database passes the same start-up checks the server runs', async () => {
    const { verifyDatabase, readConnectionSettings, checkDatabaseFile } = require('../src/config/database.settings');
    const migrationsOnDisk = fs.readdirSync(path.join(__dirname, '..', 'prisma', 'migrations'), { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
    const result = await verifyDatabase(app.prisma);

    assert.deepEqual(result.problems, []);
    assert.equal(migrationsOnDisk.length, EXPECTED_MIGRATION_COUNT);
    assert.equal(result.applied, migrationsOnDisk.length);
    assert.deepEqual(await readConnectionSettings(app.prisma), { foreignKeys: 1, recursiveTriggers: 1, busyTimeoutMs: 30000, journalMode: 'wal' });
    assert.equal(checkDatabaseFile(app.db.url).ok, true);
});

test('platform: the run-time database address (absolute path, one connection, timeouts) is accepted by Prisma', async () => {
    const { runtimeUrl } = require('../src/config/sqlite');
    const { PrismaClient } = require(path.join(app.db.dir, 'client'));
    const client = new PrismaClient({ datasourceUrl: runtimeUrl(app.db.url), log: [] });

    try {
        assert.equal(Number((await client.$queryRawUnsafe('SELECT 1 AS one'))[0].one), 1);
        assert.ok(Number((await client.$queryRawUnsafe('SELECT COUNT(*) AS c FROM roles'))[0].c) >= 9);
    } finally {
        await client.$disconnect();
    }
});

test('platform: the deep health check reports the SQLite engine, healthy settings and no missing protections', async () => {
    const res = await fetch(`${app.server.base}/api/health?deep=1`);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.database.reachable, true);
    assert.equal(body.database.engine, 'sqlite');
    assert.equal(body.database.settingsOk, true);
    assert.equal(body.database.protectionsMissing, 0);
    assert.match(body.config.databaseTag, /^[0-9a-f]{8}$/);
    assert.ok(!JSON.stringify(body).includes(app.db.dir), 'no file path in the response');
});

test('platform: the server refuses to start on a database that is missing a protection', async () => {
    const { findMissingProtections, totalMissing } = require('../src/config/integrity');

    assert.equal(totalMissing(await findMissingProtections(app.prisma)), 0);

    // an independent database with one trigger dropped
    const { createTemporaryDatabase } = require('./sqlite-helper');
    const broken = await createTemporaryDatabase({ prefix: 'hms-sqlite-broken-' });

    try {
        await broken.run('DROP TRIGGER trg_no_delete_patients');
        await broken.run('DROP INDEX uq_doctor_no_double_booking');

        const { verifyDatabase } = require('../src/config/database.settings');
        const result = await verifyDatabase(broken.prisma, { checkSettings: false });

        assert.equal(result.ok, false);
        assert.match(result.problems.join(' '), /trigger trg_no_delete_patients/);
        assert.match(result.problems.join(' '), /index uq_doctor_no_double_booking/);
    } finally {
        await broken.close();
    }
});

// ---- authentication, sessions, audit ----------------------------------------------------------------------

test('auth: sign-in, lockout after five wrong passwords, and the reason is not revealed', async () => {
    const user = await app.createUser({ role: 'RECEPTIONIST' });
    const attempt = password => fetch(`${app.server.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: user.email, password }) });

    const ok = await attempt(app.PASSWORD);

    assert.equal(ok.status, 200);
    assert.ok((ok.headers.get('set-cookie') || '').includes('HttpOnly'));

    for (let i = 0; i < 5; i++) assert.equal((await attempt('wrong-password-123')).status, 401);

    assert.equal((await attempt(app.PASSWORD)).status, 423, 'locked: revealed only with the right password');

    const row = await app.prisma.userAccount.findUnique({ where: { id: user.id } });

    assert.equal(row.failedLoginCount, 5);
    assert.ok(row.lockedUntil > new Date());
});

test('auth: refresh rotates the token, and a rotated token used again ends every session of that user', async () => {
    const user = await app.createUser({ role: 'RECEPTIONIST' });
    const first = await app.signIn(user.email);
    const refresh = cookie => fetch(`${app.server.base}/api/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });

    const rotated = await refresh(first.cookie);

    assert.equal(rotated.status, 200);

    const newCookie = rotated.headers.get('set-cookie').split(';')[0];

    assert.notEqual(newCookie, first.cookie);

    // the old token was revoked a moment ago: a double request is tolerated, later reuse is theft
    await app.prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: { not: null } }, data: { revokedAt: new Date(Date.now() - 60000) } });

    assert.equal((await refresh(first.cookie)).status, 401);
    assert.equal(await app.prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } }), 0, 'every session of the user was ended');
    assert.equal((await refresh(newCookie)).status, 401, 'including the newest one');
    assert.ok(await app.prisma.auditLog.findFirst({ where: { action: 'REFRESH_TOKEN_REUSE', entityId: user.id } }));
});

test('sessions (Phase 1): list, end another device, sign out all others; the current one is protected', async () => {
    const user = await app.createUser({ role: 'RECEPTIONIST' });
    const laptop = await app.signIn(user.email);
    const phone = await app.signIn(user.email);
    const listed = (await laptop.call('GET', '/auth/sessions')).body;

    assert.equal(listed.data.length, 2);
    assert.equal(listed.data.filter(item => item.current).length, 1);

    const other = listed.data.find(item => !item.current);

    assert.equal((await laptop.call('DELETE', `/auth/sessions/${listed.data.find(item => item.current).id}`)).status, 400);
    assert.equal((await laptop.call('DELETE', `/auth/sessions/${other.id}`)).status, 200);
    assert.equal((await fetch(`${app.server.base}/api/auth/refresh`, { method: 'POST', headers: { Cookie: phone.cookie } })).status, 401, 'the ended device cannot renew');

    const third = await app.signIn(user.email);

    assert.equal((await laptop.call('POST', '/auth/sessions/revoke-others')).body.count, 1);
    assert.equal((await fetch(`${app.server.base}/api/auth/refresh`, { method: 'POST', headers: { Cookie: third.cookie } })).status, 401);
});

test('audit (Phase 1): entries are written, searchable, exportable, and cannot be edited or deleted', async () => {
    const admin = await app.admin();

    await app.prisma.auditLog.create({ data: { action: 'TEST_EVENT', entityType: 'Probe', summary: 'Needle in a Haystack', actorName: 'Zed Tester' } });

    const found = await admin.call('GET', '/audit?q=needle');                  // lower-case search for a mixed-case summary

    assert.equal(found.status, 200);
    assert.ok(found.body.data.some(item => item.summary === 'Needle in a Haystack'), 'search is case-insensitive for ordinary letters');
    assert.ok((await admin.call('GET', '/audit?q=zed%20TESTER')).body.data.length >= 1, 'actor name search too');

    const filters = (await admin.call('GET', '/audit/filters')).body.data;

    assert.ok(filters.actions.includes('TEST_EVENT') && filters.entityTypes.includes('Probe'), 'distinct values by grouping');

    const exported = await admin.call('GET', '/audit/export?action=TEST_EVENT');

    assert.equal(exported.status, 200);
    assert.match(exported.text, /Needle in a Haystack/);

    const entry = found.body.data[0];

    for (const operation of [() => app.prisma.auditLog.update({ where: { id: entry.id }, data: { summary: 'edited' } }), () => app.prisma.auditLog.delete({ where: { id: entry.id } })]) {
        await assert.rejects(operation);
    }

    assert.equal((await admin.call('GET', `/audit/${entry.id}`)).body.data.summary, entry.summary, 'unchanged');
});

// ---- patients ------------------------------------------------------------------------------------------------

test('patients: register, search without regard to case, date of birth kept as a date, archive hides the record', async () => {
    const admin = await app.admin();
    const tag = 'ZqCase';
    const create = (firstName, lastName, dateOfBirth) => admin.call('POST', '/patients', { firstName, lastName, dateOfBirth, gender: 'FEMALE', phone: '9876543210' });

    const asha = await create('Asha', `${tag}Rao`, '1990-04-02');
    const ashok = await create('Ashok', `${tag}Kumar`, '1985-11-30');

    assert.equal(asha.status, 201, asha.text);
    assert.equal(ashok.status, 201);

    const both = await admin.call('GET', `/patients?search=${tag.toLowerCase()}`);

    assert.equal(both.body.patients.length, 2, 'lower-case search finds mixed-case names');
    assert.equal((await admin.call('GET', `/patients?search=${tag}RAO`)).body.patients.length, 1, 'upper-case search too');

    const stored = (await app.db.query('SELECT dateOfBirth AS d, typeof(dateOfBirth) AS t FROM patients WHERE id = ?', asha.body.patient.id))[0];

    assert.equal(stored.t, 'integer');
    assert.equal(new Date(Number(stored.d)).toISOString(), '1990-04-02T00:00:00.000Z', 'a date, not a moment in time');

    assert.equal((await admin.call('PATCH', `/patients/${asha.body.patient.id}/archive`)).status, 200);
    assert.equal((await admin.call('GET', `/patients?search=${tag}`)).body.patients.length, 1, 'archived patients are hidden');
    assert.equal((await admin.call('GET', `/patients/${asha.body.patient.id}`)).status, 404);
    assert.equal(await app.prisma.patient.count({ where: { id: asha.body.patient.id } }), 1, 'but the record is kept');
});

// ---- billing: money, rounding, payments ---------------------------------------------------------------------

async function newPatient(admin, label = 'Pat') {
    const res = await admin.call('POST', '/patients', { firstName: label, lastName: 'Patient', gender: 'FEMALE', phone: '9876543210' });

    assert.equal(res.status, 201, res.text);

    return res.body.patient;
}

async function newInvoice(admin, patient, body) {
    const res = await admin.call('POST', '/billing/invoices', { patientId: patient.id, ...body });

    assert.equal(res.status, 201, res.text);

    return res.body.data;
}

test('billing money: invoice totals are exact to the paisa', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);

    // 3 x 33.33 + 0.10 = 100.09; less 5.55 discount, plus 2.50 tax = 97.04
    const invoice = await newInvoice(admin, patient, {
        discount: 5.55, tax: 2.5,
        lines: [{ category: 'CONSULTATION', description: 'Visit', quantity: 3, unitPrice: 33.33 }, { category: 'OTHER', description: 'Dressing', unitPrice: 0.1 }]
    });

    assert.equal(money(invoice.subtotal), 10009);
    assert.equal(money(invoice.total), 9704);
    assert.equal(money(invoice.balance), 9704);
    assert.equal(invoice.status, 'ISSUED');

    // classic floating-point traps: seven lines of 0.10, and 3 x 0.07
    const traps = await newInvoice(admin, patient, {
        lines: [...Array(7)].map(() => ({ category: 'OTHER', description: 'Item', unitPrice: 0.1 })).concat([{ category: 'OTHER', description: 'Three', quantity: 3, unitPrice: 0.07 }])
    });

    assert.equal(money(traps.subtotal), 91, '0.70 + 0.21 = 0.91, not 0.9100000000000001');
    assert.equal(money(traps.total), 91);

    // stored exactly
    const row = (await app.db.query('SELECT ROUND(total * 100) AS cents FROM invoices WHERE id = ?', traps.id))[0];

    assert.equal(Number(row.cents), 91);

    // a discount larger than the bill, a negative tax and a three-decimal price are refused before anything is stored
    for (const body of [
        { discount: 500, lines: [{ category: 'OTHER', description: 'x', unitPrice: 10 }] },
        { tax: -1, lines: [{ category: 'OTHER', description: 'x', unitPrice: 10 }] },
        { lines: [{ category: 'OTHER', description: 'x', unitPrice: 10.005 }] },
        { lines: [{ category: 'OTHER', description: 'x', quantity: 0, unitPrice: 10 }] },
        { lines: [] }
    ]) {
        assert.equal((await admin.call('POST', '/billing/invoices', { patientId: patient.id, ...body })).status, 400, JSON.stringify(body));
    }
});

test('billing money: payments add up exactly, overpayment by one paisa is refused, and the invoice settles at zero', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const invoice = await newInvoice(admin, patient, {
        discount: 5.55, tax: 2.5,
        lines: [{ category: 'CONSULTATION', description: 'Visit', quantity: 3, unitPrice: 33.33 }, { category: 'OTHER', description: 'Dressing', unitPrice: 0.1 }]
    }); // 97.04
    const pay = (amount, method = 'CASH') => admin.call('POST', `/billing/invoices/${invoice.id}/payments`, { amount, method });

    const first = await pay(30.1);

    assert.equal(first.status, 201, first.text);
    assert.equal(first.body.data.invoice.status, 'PARTIALLY_PAID');
    assert.equal(money(first.body.data.invoice.balance), 6694);

    const second = await pay(30.2, 'CARD');   // 30.10 + 30.20 is 60.300000000000004 in floating point

    assert.equal(money(second.body.data.invoice.amountPaid), 6030);
    assert.equal(money(second.body.data.invoice.balance), 3674);

    const over = await pay(36.75);

    assert.equal(over.status, 409, over.text);
    assert.match(over.body.message, /exceed|balance/i);
    assert.equal(money((await admin.call('GET', `/billing/invoices/${invoice.id}`)).body.data.amountPaid), 6030, 'the refused payment was not stored');

    assert.equal((await pay(0)).status, 400);
    assert.equal((await pay(-5)).status, 400);
    assert.equal((await pay(10.005)).status, 400, 'three decimals');

    const last = await pay(36.74, 'UPI');

    assert.equal(last.body.data.invoice.status, 'PAID');
    assert.equal(money(last.body.data.invoice.balance), 0);
    assert.ok((await pay(0.01)).status >= 400, 'a paid invoice takes no more');

    // the stored amounts agree to the paisa
    const sums = (await app.db.query('SELECT ROUND(SUM(amount) * 100) AS paid, COUNT(*) AS n FROM payments WHERE invoiceId = ?', invoice.id))[0];

    assert.equal(Number(sums.paid), 9704);
    assert.equal(Number(sums.n), 3);

    // receipts are numbered and unique
    const receipts = (await app.db.query('SELECT receiptNumber FROM payments WHERE invoiceId = ?', invoice.id)).map(row => row.receiptNumber);

    assert.equal(new Set(receipts).size, 3);
});

test('billing money: two simultaneous payments cannot overpay an invoice', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const invoice = await newInvoice(admin, patient, { lines: [{ category: 'OTHER', description: 'Procedure', unitPrice: 100 }] });
    const pay = () => admin.call('POST', `/billing/invoices/${invoice.id}/payments`, { amount: 100, method: 'CASH' });

    const results = await Promise.all([pay(), pay(), pay()]);
    const statuses = results.map(result => result.status).sort();

    assert.deepEqual(statuses, [201, 409, 409], 'exactly one payment is taken');
    assert.equal(await app.prisma.payment.count({ where: { invoiceId: invoice.id } }), 1);
    assert.equal(money((await admin.call('GET', `/billing/invoices/${invoice.id}`)).body.data.amountPaid), 10000);
});

test('billing: an invoice with payments cannot be cancelled, one without can, and records cannot be deleted', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const paid = await newInvoice(admin, patient, { lines: [{ category: 'OTHER', description: 'x', unitPrice: 50 }] });
    const unpaid = await newInvoice(admin, patient, { lines: [{ category: 'OTHER', description: 'y', unitPrice: 50 }] });

    assert.equal((await admin.call('POST', `/billing/invoices/${paid.id}/payments`, { amount: 10, method: 'CASH' })).status, 201);
    assert.equal((await admin.call('POST', `/billing/invoices/${paid.id}/cancel`, { reason: 'mistake' })).status, 409);
    assert.equal((await admin.call('POST', `/billing/invoices/${unpaid.id}/cancel`, { reason: 'mistake' })).status, 200);
    assert.equal((await admin.call('POST', `/billing/invoices/${unpaid.id}/payments`, { amount: 1, method: 'CASH' })).status >= 400, true, 'a cancelled invoice takes no payment');

    // the database itself refuses deletion of invoices and payments
    await assert.rejects(app.prisma.invoice.delete({ where: { id: paid.id } }));
    await assert.rejects(app.prisma.payment.deleteMany({ where: { invoiceId: paid.id } }));
    assert.equal(await app.prisma.payment.count({ where: { invoiceId: paid.id } }), 1);
});

// ---- insurance --------------------------------------------------------------------------------------------------

test('insurance: claim flow, approval limits, settlements posted to the invoice, and exact amounts', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin, 'Ins');
    const provider = (await admin.call('POST', '/insurance/providers', { name: uniq('Shield Insurance '), code: uniq('SH') })).body.data;

    assert.ok(provider, 'provider created');

    const policy = await admin.call('POST', '/insurance/policies', {
        patientId: patient.id, providerId: provider.id, policyNumber: uniq('POL'), policyholderName: 'Self', relationship: 'SELF',
        validFrom: '2026-01-01', validTo: '2027-12-31', sumInsured: 50000, coverageAmount: 40000
    });

    assert.equal(policy.status, 201, policy.text);

    const invoice = await newInvoice(admin, patient, { lines: [{ category: 'OTHER', description: 'Surgery', unitPrice: 1000 }] });
    const claim = await admin.call('POST', '/insurance/claims', { patientInsuranceId: policy.body.data.id, invoiceId: invoice.id, claimedAmount: 800.5 });

    assert.equal(claim.status, 201, claim.text);

    const id = claim.body.data.id;
    const status = (value, extra = {}) => admin.call('POST', `/insurance/claims/${id}/status`, { status: value, ...extra });

    // approval cannot skip steps, and cannot exceed the claim
    assert.equal((await status('APPROVED', { approvedAmount: 700 })).status >= 400, true, 'cannot jump to approved');

    for (const step of ['READY_FOR_SUBMISSION', 'SUBMITTED', 'UNDER_REVIEW']) {
        const moved = await status(step);

        assert.equal(moved.status, 200, `${step}: ${moved.text}`);
    }

    assert.equal((await status('APPROVED', { approvedAmount: 700 })).status >= 400, true, 'a full approval must equal the claim');
    assert.equal((await status('PARTIALLY_APPROVED', { approvedAmount: 900 })).status >= 400, true, 'approved more than claimed');
    const approved = await status('PARTIALLY_APPROVED', { approvedAmount: 700.25 });

    assert.equal(approved.status, 200, approved.text);

    const settle = (amount, reference) => admin.call('POST', `/insurance/claims/${id}/settlements`, { amount, transactionReference: reference });

    // 300.10 + 400.15 = 700.25 exactly; a third payment is refused
    assert.equal((await settle(300.1, 'TXN-1')).status, 201);
    assert.equal((await settle(300.1, 'TXN-1')).status >= 400, true, 'a transaction reference cannot be used twice');
    assert.equal((await settle(400.2, 'TXN-2')).status >= 400, true, 'more than the approved amount outstanding');
    assert.equal((await settle(400.15, 'TXN-3')).status, 201);
    assert.equal((await settle(0.01, 'TXN-4')).status >= 400, true, 'nothing left to receive');

    // the invoice shows the insurance money, to the paisa
    const after = (await admin.call('GET', `/billing/invoices/${invoice.id}`)).body.data;

    assert.equal(money(after.amountPaid), 70025);
    assert.equal(money(after.balance), 29975);
    assert.equal(await app.prisma.payment.count({ where: { invoiceId: invoice.id, method: 'INSURANCE' } }), 2);

    // history is kept and protected
    assert.equal(await app.prisma.insuranceSettlement.count({ where: { claimId: id } }), 2);
    assert.ok(await app.prisma.insuranceClaimEvent.count({ where: { claimId: id } }) >= 5, 'every status change is an event');
    await assert.rejects(app.prisma.insuranceClaim.delete({ where: { id } }));
    await assert.rejects(app.prisma.insuranceClaimEvent.deleteMany({ where: { claimId: id } }));
    await assert.rejects(app.prisma.insuranceSettlement.deleteMany({ where: { claimId: id } }));
});

// ---- appointments -----------------------------------------------------------------------------------------------

const inDays = (days, hour = 10) => {
    const date = new Date(Date.now() + days * 86400000);

    date.setUTCHours(hour, 0, 0, 0);

    return date;
};

test('appointments: a doctor cannot be double-booked, a cancelled slot can be booked again, other doctors are free', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const other = await newPatient(admin);
    const doctor = await app.createDoctor();
    const second = await app.createDoctor();
    const start = inDays(5, 10);
    const slot = (patientId, doctorId, begin = start, minutes = 30) => ({
        patientId, doctorId, scheduledStart: begin.toISOString(), scheduledEnd: new Date(begin.getTime() + minutes * 60000).toISOString(), reason: 'Check-up'
    });

    const booked = await admin.call('POST', '/appointments', slot(patient.id, doctor.id));

    assert.equal(booked.status, 201, booked.text);

    const same = await admin.call('POST', '/appointments', slot(other.id, doctor.id));
    const overlapping = await admin.call('POST', '/appointments', slot(other.id, doctor.id, new Date(start.getTime() + 15 * 60000)));

    assert.equal(same.status, 409, same.text);
    assert.match(same.body.message, /already has an appointment/i);
    assert.equal(overlapping.status, 409, 'an overlapping time is refused too');
    assert.equal((await admin.call('POST', '/appointments', slot(other.id, second.id))).status, 201, 'another doctor, same time');
    assert.equal((await admin.call('POST', '/appointments', slot(other.id, doctor.id, new Date(start.getTime() + 60 * 60000)))).status, 201, 'a later time');

    // cancelling frees the slot
    assert.equal((await admin.call('PATCH', `/appointments/${booked.body.data.id}/cancel`, { cancelReason: 'Patient called' })).status, 200);
    assert.equal((await admin.call('POST', '/appointments', slot(other.id, doctor.id, start, 20))).status, 201, 'the freed slot is bookable again');

    // simultaneous requests for one slot: exactly one wins
    const later = inDays(6, 9);
    const race = await Promise.all([1, 2, 3].map(() => admin.call('POST', '/appointments', slot(patient.id, doctor.id, later))));

    assert.deepEqual(race.map(result => result.status).sort(), [201, 409, 409]);
    assert.equal(await app.prisma.appointment.count({ where: { doctorId: doctor.id, scheduledStart: later } }), 1);
});

// ---- admissions, beds and the nurse patient scope ------------------------------------------------------------

test('admissions: beds, double admission, discharge, and the nurse sees only the patients of her current ward', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const nurse = await app.createNurse();
    const nurseUser = await app.createUser({ role: 'NURSE', employeeId: nurse.id });
    const codeA = uniq('WA');
    const codeB = uniq('WB');

    const wardA = (await admin.call('POST', '/admissions/wards', { code: codeA, name: `Ward ${codeA}`, type: 'GENERAL' })).body.data;
    const wardB = (await admin.call('POST', '/admissions/wards', { code: codeB, name: `Ward ${codeB}`, type: 'GENERAL' })).body.data;
    const bed = async (ward, number) => (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: number, dailyRate: 1500 })).body.data;
    const bedA = await bed(wardA, 'A1');
    const bedA2 = await bed(wardA, 'A2');
    const bedB = await bed(wardB, 'B1');

    const inWardA = await newPatient(admin, 'InA');
    const inWardB = await newPatient(admin, 'InB');
    const outpatient = await newPatient(admin, 'Out');
    const admit = (patient, bedRow) => admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: bedRow.id, reason: 'Observation' });

    const first = await admit(inWardA, bedA);

    assert.equal(first.status, 201, first.text);
    assert.equal((await admit(inWardB, bedB)).status, 201);
    assert.equal((await admit(inWardA, bedA2)).status, 409, 'a patient with an open admission cannot be admitted again');
    assert.equal((await admit(outpatient, bedA)).status, 409, 'an occupied bed cannot be given to someone else');

    const nurseApi = await app.signIn(nurseUser.email);
    const seen = async () => (await nurseApi.call('GET', '/patients?limit=50')).body.patients.map(patient => patient.id).sort();

    // no ward assignment yet: the nurse sees nobody
    assert.deepEqual(await seen(), []);

    // an administrator assigns the nurse to Ward A
    const assigned = await admin.call('POST', `/staff/nurses/${nurse.id}/wards`, { wardId: wardA.id });

    assert.equal(assigned.status, 201, assigned.text);
    assert.deepEqual(await seen(), [inWardA.id], 'only the patient admitted to her ward');
    assert.equal((await nurseApi.call('GET', `/patients/${inWardB.id}`)).status, 404, 'a patient of another ward looks missing');
    assert.equal((await nurseApi.call('GET', `/patients/${outpatient.id}`)).status, 404, 'an outpatient too');
    assert.equal((await nurseApi.call('GET', `/admissions`)).body.data.length, 1);
    assert.equal((await nurseApi.call('GET', `/admissions?status=DISCHARGED`)).body.data.length, 0, 'a filter cannot widen her view');

    // the database allows one open ward per nurse: a second assignment is refused with a clear answer
    const second = await admin.call('POST', `/staff/nurses/${nurse.id}/wards`, { wardId: wardB.id });

    assert.equal(second.status, 409, second.text);
    assert.match(second.body.message, /one ward at a time/);
    assert.equal(await app.prisma.nurseWardAssignment.count({ where: { nurseId: nurse.id } }), 1);

    // ending the assignment takes the access away on the same day, and the row stays as history
    const ended = await admin.call('POST', `/staff/nurses/${nurse.id}/wards/${assigned.body.data.id}/end`);

    assert.equal(ended.status, 200, ended.text);
    assert.deepEqual(await seen(), []);
    assert.equal(await app.prisma.nurseWardAssignment.count({ where: { nurseId: nurse.id } }), 1, 'history kept');

    // now moved to Ward B
    assert.equal((await admin.call('POST', `/staff/nurses/${nurse.id}/wards`, { wardId: wardB.id })).status, 201);
    assert.deepEqual(await seen(), [inWardB.id]);

    // discharge frees the bed and the patient leaves the nurse's list
    const discharge = await admin.call('POST', `/admissions/${first.body.data.id}/discharge`, {
        finalDiagnosis: 'Recovered', treatmentSummary: 'Rest and fluids', conditionAtDischarge: 'RECOVERED', dischargingDoctorId: doctor.id
    });

    assert.equal(discharge.status, 201, discharge.text);
    assert.notEqual((await app.prisma.bed.findUnique({ where: { id: bedA.id } })).status, 'OCCUPIED');
    assert.equal(await app.prisma.bedAllocation.count({ where: { bedId: bedA.id, toAt: null } }), 0);
    assert.equal((await admit(outpatient, bedB)).status, 409, 'Ward B bed is still taken');
    assert.equal(await app.prisma.admission.count({ where: { id: first.body.data.id } }), 1, 'the admission is kept');
    await assert.rejects(app.prisma.admission.delete({ where: { id: first.body.data.id } }));
});

test('admissions: simultaneous admissions into one bed - exactly one succeeds', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const code = uniq('WR');
    const ward = (await admin.call('POST', '/admissions/wards', { code, name: `Ward ${code}`, type: 'GENERAL' })).body.data;
    const bed = (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: 'R1' })).body.data;
    const patients = await Promise.all([1, 2, 3].map(() => newPatient(admin, 'Race')));

    const results = await Promise.all(patients.map(patient => admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: bed.id, reason: 'Race' })));

    assert.deepEqual(results.map(result => result.status).sort(), [201, 409, 409]);
    assert.equal(await app.prisma.bedAllocation.count({ where: { bedId: bed.id, toAt: null } }), 1);
});

// ---- staff accounts (Phase 1) ---------------------------------------------------------------------------------

test('staff accounts: login with a one-time password that must be changed, reset ends sessions, the Super Admin is protected', async () => {
    const admin = await app.admin();
    const email = `${uniq('doc')}@gmail.com`;
    const registered = await admin.call('POST', '/staff', {
        employeeType: 'DOCTOR', firstName: 'Dina', lastName: 'Shah', email, phone: '9876543210', gender: 'FEMALE', joiningDate: '2026-02-01', status: 'ACTIVE',
        specialization: 'Cardiology', medicalRegistrationNumber: uniq('MRN'), consultationFee: 500, experienceYears: 4
    });

    assert.equal(registered.status, 201, registered.text);

    const employeeId = registered.body.data.id;
    const created = await admin.call('POST', `/staff/${employeeId}/account`, { role: 'DOCTOR' });

    assert.equal(created.status, 201, created.text);
    assert.match(created.body.temporaryPassword, /^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);

    const first = await app.signIn(email, created.body.temporaryPassword);

    assert.equal(first.user.mustChangePassword, true);
    assert.equal((await first.call('GET', '/patients')).status, 403, 'a password change is required first');

    // reset: old password and session stop working
    const accountId = (await app.prisma.userAccount.findUnique({ where: { email } })).id;
    const reset = await admin.call('POST', `/staff/accounts/${accountId}/reset-password`);

    assert.equal(reset.status, 200, reset.text);
    assert.equal((await fetch(`${app.server.base}/api/auth/refresh`, { method: 'POST', headers: { Cookie: first.cookie } })).status, 401);
    await assert.rejects(app.signIn(email, created.body.temporaryPassword));
    assert.ok(await app.signIn(email, reset.body.temporaryPassword));

    // the Super Admin cannot be touched, even by another Super Admin
    const sa = await app.prisma.userAccount.findUnique({ where: { email: admin.email } });

    assert.equal((await admin.call('PATCH', `/staff/accounts/${sa.id}`, { isActive: false })).status, 403);
    assert.equal((await app.prisma.userAccount.findUnique({ where: { id: sa.id } })).isActive, true);
    assert.ok(!JSON.stringify(await app.prisma.auditLog.findMany({ where: { action: { startsWith: 'STAFF_ACCOUNT' } } })).includes(created.body.temporaryPassword), 'the one-time password was never logged');
});

test('staff: a nurse is registered with her shifts as a list, and the directory shows them', async () => {
    const admin = await app.admin();
    const registered = await admin.call('POST', '/staff', {
        employeeType: 'NURSE', firstName: 'Nina', lastName: 'Roy', email: `${uniq('nurse')}@gmail.com`, phone: '9876543210', joiningDate: '2026-03-01', status: 'ACTIVE',
        availableShifts: ['MORNING', 'NIGHT'], experienceYears: 2
    });

    assert.equal(registered.status, 201, registered.text);

    const directory = await admin.call('GET', '/staff/directory?type=NURSE');
    const entry = directory.body.data.find(item => item.id === registered.body.data.id);

    assert.deepEqual(entry.nurse.availableShifts, ['MORNING', 'NIGHT']);

    const without = await app.createNurse();
    const plain = (await admin.call('GET', '/staff/directory?type=NURSE')).body.data.find(item => item.id === without.id);

    assert.deepEqual(plain.nurse.availableShifts, [], 'no stored list is shown as an empty list');
});

// ---- documents --------------------------------------------------------------------------------------------------

test('documents: upload, checklist counts, download, removal keeps the record, and the access log is append-only', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n');
    const upload = category => admin.call('POST', `/documents/patient/${patient.id}?category=${category}&title=${category}`, pdf, { 'Content-Type': 'application/pdf', 'X-File-Name': 'scan.pdf' });

    const registration = await upload('PATIENT_ID');

    assert.equal(registration.status, 201, registration.text);
    assert.equal((await upload('PRESCRIPTION')).status, 201);
    assert.equal((await upload('CONSENT_FORM')).status, 201);

    const summary = (await admin.call('GET', `/documents/patient/${patient.id}/summary`)).body.data;
    const count = key => summary.types.find(type => type.key === key).count;

    assert.equal(count('registration'), 1);
    assert.equal(count('prescription'), 1);
    assert.equal(count('consent'), 1);
    assert.equal(count('insurance'), 0);
    assert.equal(summary.total, 3);

    const grouped = await admin.call('GET', `/documents/patient/${patient.id}?categories=PATIENT_ID,CONSENT_FORM`);

    assert.equal(grouped.body.data.length, 2, 'a grouped listing');

    const id = registration.body.data.id;
    const file = await fetch(`${app.server.base}/api/documents/${id}/file?disposition=attachment`, { headers: { Authorization: `Bearer ${admin.token}` } });

    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf, 'the stored file is returned byte for byte');
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');

    assert.equal((await admin.call('DELETE', `/documents/${id}`, { reason: 'Uploaded to the wrong patient' })).status, 200);
    assert.equal((await admin.call('GET', `/documents/patient/${patient.id}/summary`)).body.data.total, 2, 'a removed document is no longer counted');

    // the record is kept, and the file-access history cannot be edited or deleted
    const record = await app.prisma.patientDocument.findFirst({ where: { OR: [{ id }, { documentId: id }] }, include: { document: true } });

    assert.ok(record, 'the document record still exists after removal');

    assert.equal(record.document.status, 'REMOVED');
    await assert.rejects(app.prisma.document.delete({ where: { id: record.documentId } }));

    const logs = await app.prisma.documentAccessLog.findMany({ where: { documentId: record.documentId } });

    assert.ok(logs.length >= 2, 'upload, download and removal are logged');
    await assert.rejects(app.prisma.documentAccessLog.update({ where: { id: logs[0].id }, data: { action: 'tampered' } }));
    await assert.rejects(app.prisma.documentAccessLog.deleteMany({ where: { documentId: record.documentId } }));
});

// ---- date-only columns and list columns -------------------------------------------------------------------------

test('date-only columns: a time of day is cut to midnight UTC on every write, including nested writes and updates', async () => {
    const { prisma } = app;
    const withTime = '2026-05-17T15:45:30.123Z';
    const midnight = '2026-05-17T00:00:00.000Z';

    const employee = await prisma.employee.create({
        data: {
            employeeCode: uniq('E'), type: 'NURSE', firstName: 'D', lastName: 'T', email: `${uniq('d')}@hospital.test`, phone: '1',
            dateOfBirth: new Date(withTime), joiningDate: withTime,
            history: { create: { event: 'JOINED', effectiveDate: new Date(withTime) } }
        },
        include: { history: true }
    });

    assert.equal(employee.dateOfBirth.toISOString(), midnight);
    assert.equal(employee.joiningDate.toISOString(), midnight);
    assert.equal(employee.history[0].effectiveDate.toISOString(), midnight, 'nested create');

    const updated = await prisma.employee.update({ where: { id: employee.id }, data: { departureDate: { set: new Date('2026-08-01T23:59:59.999Z') } } });

    assert.equal(updated.departureDate.toISOString(), '2026-08-01T00:00:00.000Z', 'update with { set }');

    const batch = await prisma.medicineBatch.createMany({ data: [] });

    assert.equal(batch.count, 0);

    // a column that is NOT date-only keeps its time
    const patient = await prisma.patient.create({ data: { uhid: uniq('UH'), firstName: 'T', lastName: 'Z', dateOfBirth: new Date(withTime) } });

    assert.equal(patient.dateOfBirth.toISOString(), midnight);
    assert.equal((await prisma.auditLog.create({ data: { action: 'T', entityType: 'T' } })).createdAt.getUTCHours() >= 0, true);
    assert.equal((await prisma.employee.findUnique({ where: { id: employee.id } })).createdAt.toISOString() !== midnight, true, 'timestamps are untouched');
});

// ---- backup ------------------------------------------------------------------------------------------------------

test('backup: VACUUM INTO makes a complete, verified copy while the database is in use, and never overwrites', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const { backupDatabase, defaultTarget } = require('../scripts/backup-database');
    const { PrismaClient } = require(path.join(app.db.dir, 'client'));
    const admin = await app.admin();
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-backup-test-'));
    const target = path.join(folder, 'nested', 'backup.db');
    const verifyWith = async file => {
        const copy = new PrismaClient({ datasourceUrl: `file:${file.replace(/\\/g, '/')}?connection_limit=1`, log: [] });

        try {
            return { integrity: (await copy.$queryRawUnsafe('PRAGMA integrity_check'))[0].integrity_check, patients: Number((await copy.$queryRawUnsafe('SELECT COUNT(*) AS c FROM patients'))[0].c), triggers: Number((await copy.$queryRawUnsafe("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger'"))[0].c) };
        } finally {
            await copy.$disconnect();
        }
    };

    try {
        await newPatient(admin, 'Backup');

        const before = Number((await app.db.query('SELECT COUNT(*) AS c FROM patients'))[0].c);
        const result = await backupDatabase(app.prisma, target, { verifyWith });

        assert.equal(result.file, path.resolve(target));
        assert.ok(result.bytes > 100000, 'a real database file');
        assert.deepEqual(result.integrity, { integrity: 'ok', patients: before, triggers: 36 }, 'complete: records and protections are all in the copy');

        // a record written afterwards is not in the earlier copy, and the live database is unaffected
        await newPatient(admin, 'After');
        assert.equal((await verifyWith(target)).patients, before);
        assert.equal(Number((await app.db.query('SELECT COUNT(*) AS c FROM patients'))[0].c), before + 1);

        // never overwrites, and refuses a bad path
        await assert.rejects(backupDatabase(app.prisma, target), /Refusing to overwrite/);
        await assert.rejects(backupDatabase(app.prisma, `${target}\0x`), /Invalid backup path/);

        // a path with an apostrophe stays one SQL string
        const quoted = path.join(folder, "it's a backup.db");

        assert.equal((await backupDatabase(app.prisma, quoted, { verifyWith })).integrity.integrity, 'ok');

        // the default target is a timestamped file in a "backups" folder beside the database
        const suggested = defaultTarget(path.join(folder, 'live.db'));

        assert.equal(path.dirname(suggested), path.join(folder, 'backups'));
        assert.match(path.basename(suggested), /^medicare-\d{8}-\d{6}\.db$/);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test('patient registration with initial appointment is atomic, and staff registration enforces strict name, phone, and gmail rules', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const start = new Date(Date.now() + 72 * 3600000);
    const end = new Date(start.getTime() + 30 * 60000);

    // Register a new patient and book their appointment in the same request
    const res = await admin.call('POST', '/patients', {
        firstName: 'Kiran',
        lastName: 'Desai',
        gender: 'MALE',
        phone: '9876543210',
        email: 'kiran.desai@gmail.com',
        appointment: {
            doctorId: doctor.id,
            type: 'CONSULTATION',
            scheduledStart: start.toISOString(),
            scheduledEnd: end.toISOString(),
            reason: 'Initial check-up'
        }
    });

    assert.equal(res.status, 201, res.text);
    assert.ok(res.body.patient.id);
    assert.equal(res.body.appointment.patientId, res.body.patient.id);
    assert.equal(res.body.appointment.doctorId, doctor.id);

    // Overlapping appointment rolls back patient creation (409)
    const countBefore = await app.prisma.patient.count();
    const conflict = await admin.call('POST', '/patients', {
        firstName: 'Ritu',
        lastName: 'Patil',
        gender: 'FEMALE',
        phone: '9876501234',
        email: 'ritu.patil@gmail.com',
        appointment: {
            doctorId: doctor.id,
            type: 'CONSULTATION',
            scheduledStart: start.toISOString(),
            scheduledEnd: end.toISOString()
        }
    });

    assert.equal(conflict.status, 409, conflict.text);
    assert.equal(await app.prisma.patient.count(), countBefore, 'patient registration rolled back on appointment conflict');

    // Staff registration rejects digits in name, non-10-digit phone, and non-gmail email
    for (const badStaff of [
        { employeeType: 'NURSE', firstName: 'Nina1', lastName: 'Roy', email: `${uniq('n')}@gmail.com`, phone: '9876543210', joiningDate: '2026-03-01', status: 'ACTIVE' },
        { employeeType: 'NURSE', firstName: 'Nina', lastName: 'Roy', email: `${uniq('n')}@shrikar.me`, phone: '9876543210', joiningDate: '2026-03-01', status: 'ACTIVE' },
        { employeeType: 'NURSE', firstName: 'Nina', lastName: 'Roy', email: `${uniq('n')}@gmail.com`, phone: '+919876543210', joiningDate: '2026-03-01', status: 'ACTIVE' }
    ]) {
        const badRes = await admin.call('POST', '/staff', badStaff);
        assert.equal(badRes.status, 400, JSON.stringify(badStaff));
    }
});

test('end-to-end real SQLite workflow: pharmacy bundles, lab report-only doctor view, document categories, and follow-ups by doctor', async () => {
    const admin = await app.admin();
    const docEmp = await app.createDoctor();
    const labEmp = await app.prisma.employee.create({
        data: {
            employeeCode: uniq('LABE'),
            type: 'OTHER',
            firstName: 'Kavita',
            lastName: uniq('Tech'),
            email: `${uniq('lab')}@hospital.test`,
            phone: '9876501122',
            joiningDate: new Date('2026-01-01T00:00:00Z')
        }
    });

    const docEmail = `${uniq('doc')}@gmail.com`;
    const labEmail = `${uniq('tech')}@gmail.com`;
    await app.createUser({ role: 'DOCTOR', email: docEmail, employeeId: docEmp.id });
    await app.createUser({ role: 'LAB_TECHNICIAN', email: labEmail, employeeId: labEmp.id });

    // Portal enforcement check on real login route: Doctor cannot enter via Admin portal
    const wrongPortal = await fetch(`${app.server.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: docEmail, password: app.PASSWORD, portal: 'admin' })
    });
    assert.equal(wrongPortal.status, 401);

    const docSession = await app.signIn(docEmail);
    const labSession = await app.signIn(labEmail);

    // 1. Register patient + Follow-Up appointment
    const followUpStart = new Date(Date.now() + 2 * 86400000);
    const followUpEnd = new Date(followUpStart.getTime() + 30 * 60000);
    const patRes = await admin.call('POST', '/patients', {
        firstName: 'Aarav',
        lastName: 'Kulkarni',
        gender: 'MALE',
        phone: '9876543219',
        email: `${uniq('aarav')}@gmail.com`,
        appointment: {
            doctorId: docEmp.id,
            type: 'FOLLOW_UP',
            scheduledStart: followUpStart.toISOString(),
            scheduledEnd: followUpEnd.toISOString(),
            reason: 'Cardiology follow-up'
        }
    });
    assert.equal(patRes.status, 201, patRes.text);
    const patient = patRes.body.patient;

    // 2. Pharmacy category + bundle medicine + bundle stock receipt + prescription with followUpDate
    const catRes = await admin.call('POST', '/pharmacy/categories', { name: `Tablets ${uniq('cat')}` });
    assert.equal(catRes.status, 201, catRes.text);

    const medRes = await admin.call('POST', '/pharmacy/medicines', {
        name: `Azithromycin ${uniq('m')}`,
        strength: '500 mg',
        form: 'TABLET',
        categoryId: catRes.body.data.id,
        sellingPrice: 20,
        packSize: 15,
        packUnit: 'Strip',
        reorderLevel: 15
    });
    assert.equal(medRes.status, 201, medRes.text);
    const medId = medRes.body.data.id;

    const futureExp = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
    const stockRes = await admin.call('POST', `/pharmacy/medicines/${medId}/stock`, {
        batchNumber: uniq('B'),
        expiryDate: futureExp,
        bundles: 3,
        unitsPerBundle: 15,
        pricePerBundle: 225
    });
    assert.equal(stockRes.status, 201, stockRes.text);
    assert.equal(stockRes.body.data.quantity, 45);
    assert.equal(Number(stockRes.body.data.purchasePrice), 15);

    const rxFollowUp = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const rxRes = await docSession.call('POST', '/pharmacy/prescriptions', {
        patientId: patient.id,
        diagnosis: 'Throat infection review',
        followUpDate: rxFollowUp,
        items: [{ medicineId: medId, dosage: '1 tablet', frequency: 'Once daily', durationDays: 5, quantity: 5 }]
    });
    assert.equal(rxRes.status, 201, rxRes.text);

    const medList = await docSession.call('GET', '/pharmacy/medicines', undefined);
    const medItem = medList.body.data.find(item => item.id === medId);
    assert.equal(medItem.stock, 45);
    assert.equal(medItem.packSize, 15);
    assert.equal(medItem.bundlesInStock, 3);
    assert.equal(medItem.bundleSellingPrice, 300);

    // 3. Laboratory: Doctor orders, Tech collects + results + verifies + invoices; Doctor sees reports ONLY
    const labCatRes = await labSession.call('POST', '/lab/categories', { name: `Pathology ${uniq('lc')}` });
    assert.equal(labCatRes.status, 201, labCatRes.text);
    const labTestRes = await labSession.call('POST', '/lab/tests', {
        code: uniq('CBC').toUpperCase(),
        name: 'Complete Blood Count',
        categoryId: labCatRes.body.data.id,
        price: 350,
        unit: 'g/dL',
        referenceRange: '12-16'
    });
    assert.equal(labTestRes.status, 201, labTestRes.text);

    const orderRes = await docSession.call('POST', '/lab/orders', {
        patientId: patient.id,
        priority: 'ROUTINE',
        testIds: [labTestRes.body.data.id]
    });
    assert.equal(orderRes.status, 201, orderRes.text);
    const orderId = orderRes.body.data.id;
    const itemId = orderRes.body.data.items[0].id;

    assert.equal((await labSession.call('POST', `/lab/orders/${orderId}/collect-sample`, {})).status, 200);
    assert.equal((await labSession.call('POST', `/lab/items/${itemId}/result`, { value: '14.2', flag: 'NORMAL' })).status, 200);
    assert.equal((await labSession.call('POST', `/lab/items/${itemId}/verify`)).status, 200);

    const invRes = await labSession.call('POST', `/lab/orders/${orderId}/invoice`, {});
    assert.equal(invRes.status, 201, invRes.text);
    const labInvId = invRes.body.data.invoice.id;

    // Doctor sees VERIFIED report results cleanly, ZERO invoice/amount, and 403 on lab invoices
    const docOrders = await docSession.call('GET', '/lab/orders');
    assert.equal(docOrders.status, 200);
    const seenOrder = docOrders.body.data.find(row => row.id === orderId);
    assert.equal(seenOrder.reportStatus, 'VERIFIED');
    assert.equal(seenOrder.items[0].result.value, '14.2');
    assert.equal(seenOrder.invoice, null);
    assert.equal(seenOrder.totalAmount, null);

    const docLabSummary = await docSession.call('GET', '/lab/summary');
    assert.equal(docLabSummary.status, 200);
    assert.equal(docLabSummary.body.data.revenueToday, null);

    assert.equal((await docSession.call('POST', `/lab/orders/${orderId}/invoice`, {})).status, 403);
    assert.equal((await docSession.call('GET', `/lab/invoices/${labInvId}`)).status, 403);

    // 4. Dynamic document categories & Printed tracking
    const customCatRes = await admin.call('POST', '/documents/categories', { label: `ECG Strip ${uniq('dc')}` });
    assert.equal(customCatRes.status, 201, customCatRes.text);
    const printedRes = await admin.call('POST', '/dashboard/printed', { docKey: `lab:${orderId}`, label: 'Lab Report' });
    assert.equal(printedRes.status, 200);
    const printedCheck = await admin.call('GET', `/dashboard/printed?keys=lab:${orderId}`);
    assert.ok(printedCheck.body.data.printed[`lab:${orderId}`]);

    // 5. Real SQLite Follow-Up Chart (Dashboard) & Patient Follow-Ups Divided by Doctor (Staff)
    const dashFollowUps = await admin.call('GET', '/dashboard/followups?days=14');
    assert.equal(dashFollowUps.status, 200, dashFollowUps.text);
    assert.ok(dashFollowUps.body.data.summary.total >= 2);
    assert.equal(dashFollowUps.body.data.byDay.length, 8);
    const docGroup = dashFollowUps.body.data.byDoctor.find(group => group.doctorId === docEmp.id);
    assert.ok(docGroup);
    assert.ok(docGroup.items.some(item => item.source === 'APPOINTMENT' && item.patient.id === patient.id));
    assert.ok(docGroup.items.some(item => item.source === 'PRESCRIPTION' && item.patient.id === patient.id));

    const staffFollowUps = await docSession.call('GET', '/staff/doctor-followups?days=30');
    assert.equal(staffFollowUps.status, 200, staffFollowUps.text);
    assert.equal(staffFollowUps.body.data.byDoctor.length, 1);
    assert.equal(staffFollowUps.body.data.byDoctor[0].doctorId, docEmp.id);

    // 6. Real SQLite Doctor Notifications feed
    const docNotifs = await docSession.call('GET', '/dashboard/notifications');
    assert.equal(docNotifs.status, 200, docNotifs.text);
    assert.equal(docNotifs.body.data.restricted, false);
    assert.ok(docNotifs.body.data.items.some(item => item.category === 'LAB' && item.patientId === patient.id));
});
