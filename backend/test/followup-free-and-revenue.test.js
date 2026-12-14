// Free follow-up period (30 days by default) and head-only revenue, on the real application and a real temporary SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startRealApp } = require('./sqlite-app-helper');
const window = require('../src/modules/appointments/followup-window');

let app;

test.before(async () => { app = await startRealApp(); });
test.after(async () => { if (app) await app.close(); });

const DAY = 86400000;
let counter = 0;

async function patient(admin, firstName) {
    const res = await admin.call('POST', '/patients', { firstName, lastName: 'Followup', gender: 'MALE', phone: '9876543210' });

    assert.equal(res.status, 201, res.text);

    return res.body.patient;
}

function visit(patientId, doctorId, daysAgo, { status = 'COMPLETED', type = 'CONSULTATION' } = {}) {
    const start = new Date(Date.now() - daysAgo * DAY);

    counter += 1;

    return app.prisma.appointment.create({
        data: {
            appointmentNumber: `APT-T-${Date.now()}-${counter}`, patientId, doctorId, type, status,
            scheduledStart: start, scheduledEnd: new Date(start.getTime() + 15 * 60000)
        }
    });
}

test('rules: a visit inside the free period is free, the first one after it is charged and starts a new period', () => {
    const visits = [{ id: 'a', day: '2026-12-01' }, { id: 'b', day: '2026-12-20' }, { id: 'c', day: '2026-12-31' }, { id: 'd', day: '2027-01-02' }];
    const result = window.classifyVisits(visits, 30);

    assert.equal(result.get('a').free, false, 'the first visit is charged');
    assert.equal(result.get('b').free, true);
    assert.equal(result.get('c').free, true, 'day 30 is still free');
    assert.equal(result.get('d').free, false, 'day 32 is charged again');
    assert.equal(result.get('d').startedOn, '2027-01-02');

    assert.deepEqual(window.windowStatus([{ id: 'a', day: '2026-12-14' }], '2026-12-14', 30), { status: 'ACTIVE', freeDays: 30, lastChargedOn: '2026-12-14', endsOn: '2027-01-13', daysLeft: 30 });
    assert.equal(window.windowStatus([{ id: 'a', day: '2026-12-14' }], '2027-01-13', 30).daysLeft, 0);
    assert.equal(window.windowStatus([{ id: 'a', day: '2026-12-14' }], '2027-01-14', 30).status, 'EXPIRED');
    assert.equal(window.windowStatus([], '2027-01-14', 30).status, 'NONE');
});

test('billing suggestions: follow-ups inside 30 days cost nothing, after 30 days the fee is charged again', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const person = await patient(admin, 'Fee');

    await app.prisma.doctorProfile.update({ where: { employeeId: doctor.id }, data: { consultationFee: 500 } });
    const a = await visit(person.id, doctor.id, 50);
    const b = await visit(person.id, doctor.id, 40, { type: 'FOLLOW_UP' });
    const c = await visit(person.id, doctor.id, 10);
    const d = await visit(person.id, doctor.id, 0, { type: 'FOLLOW_UP' });
    await visit(person.id, doctor.id, 5, { status: 'NO_SHOW' }); // never attended: must not matter

    const res = await admin.call('GET', `/billing/patients/${person.id}/billable`);

    assert.equal(res.status, 200, res.text);

    const byId = Object.fromEntries(res.body.data.appointments.map(item => [item.appointmentId, item]));

    assert.equal(Number(byId[a.id].unitPrice), 500);
    assert.equal(Number(byId[b.id].unitPrice), 0);
    assert.equal(byId[b.id].freeFollowUp, true);
    assert.match(byId[b.id].description, /Free follow-up/);
    assert.equal(Number(byId[c.id].unitPrice), 500, '40 days after the first paid visit: charged again');
    assert.equal(Number(byId[d.id].unitPrice), 0, '10 days after the second paid visit: free');
});

test('a different doctor is not covered by the free period of the first doctor', async () => {
    const admin = await app.admin();
    const first = await app.createDoctor();
    const second = await app.createDoctor();
    const person = await patient(admin, 'Two');

    await app.prisma.doctorProfile.updateMany({ where: { employeeId: { in: [first.id, second.id] } }, data: { consultationFee: 300 } });
    await visit(person.id, first.id, 5);
    const other = await visit(person.id, second.id, 0);
    const res = await admin.call('GET', `/billing/patients/${person.id}/billable`);
    const line = res.body.data.appointments.find(item => item.appointmentId === other.id);

    assert.equal(Number(line.unitPrice), 300);
});

test('follow-up list shows the countdown, and the head can change the number of free days', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const person = await patient(admin, 'Count');

    await visit(person.id, doctor.id, 10); // paid visit 10 days ago: 20 days left
    const due = new Date(Date.now() + 5 * DAY);
    const future = await app.prisma.appointment.create({
        data: { appointmentNumber: `APT-F-${Date.now()}`, patientId: person.id, doctorId: doctor.id, type: 'FOLLOW_UP', status: 'SCHEDULED', scheduledStart: due, scheduledEnd: new Date(due.getTime() + 900000) }
    });

    const list = await admin.call('GET', '/dashboard/followups?days=30');

    assert.equal(list.status, 200, list.text);

    const item = list.body.data.items.find(entry => entry.recordId === future.id);

    assert.equal(item.freeWindow.status, 'ACTIVE');
    assert.equal(item.freeWindow.daysLeft, 20);
    assert.equal(item.freeWindow.freeOnDueDate, true);

    const policy = await admin.call('GET', '/appointments/followup-policy');

    assert.equal(policy.body.data.freeDays, 30);
    assert.equal(policy.body.data.canChange, true);

    assert.equal((await admin.call('PATCH', '/appointments/followup-policy', { freeDays: 7 })).status, 200);

    const shorter = (await admin.call('GET', '/dashboard/followups?days=30')).body.data.items.find(entry => entry.recordId === future.id);

    assert.equal(shorter.freeWindow.freeDays, 7);
    assert.equal(shorter.freeWindow.status, 'EXPIRED', '10 days ago is outside a 7-day period');

    for (const bad of [0, 366, 2.5, 'abc']) assert.equal((await admin.call('PATCH', '/appointments/followup-policy', { freeDays: bad })).status, 400, `freeDays ${bad}`);

    assert.equal((await admin.call('PATCH', '/appointments/followup-policy', { freeDays: 30 })).status, 200);
});

test('only the hospital head can change the free period', async () => {
    const receptionist = await app.signIn((await app.createUser({ role: 'RECEPTIONIST' })).email);
    const seen = await receptionist.call('GET', '/appointments/followup-policy');

    assert.equal(seen.status, 200);
    assert.equal(seen.body.data.canChange, false);

    const denied = await receptionist.call('PATCH', '/appointments/followup-policy', { freeDays: 1 });

    assert.equal(denied.status, 403);
    assert.equal((await (await app.admin()).call('GET', '/appointments/followup-policy')).body.data.freeDays, 30);
});

test('revenue totals are sent only to the hospital head', async () => {
    const admin = await app.admin();
    const hospitalAdmin = await app.signIn((await app.createUser({ role: 'HOSPITAL_ADMIN' })).email);
    const receptionist = await app.signIn((await app.createUser({ role: 'RECEPTIONIST' })).email);
    const accountant = await app.signIn((await app.createUser({ role: 'ACCOUNTANT' })).email);
    const pharmacist = await app.signIn((await app.createUser({ role: 'PHARMACIST' })).email);
    const labTech = await app.signIn((await app.createUser({ role: 'LAB_TECHNICIAN' })).email);

    for (const head of [admin, hospitalAdmin]) {
        const billing = (await head.call('GET', '/billing/summary')).body.data;

        assert.equal(billing.revenueVisible, true);
        assert.equal(typeof billing.totalRevenue, 'number');
        assert.equal(typeof billing.collectedToday, 'number');
        assert.equal(typeof (await head.call('GET', '/pharmacy/summary')).body.data.revenueToday, 'number');
        assert.equal(typeof (await head.call('GET', '/lab/summary')).body.data.revenueToday, 'number');
    }

    for (const staff of [receptionist, accountant]) {
        const res = await staff.call('GET', '/billing/summary');

        assert.equal(res.status, 200);
        assert.equal(res.body.data.revenueVisible, false);

        for (const key of ['totalRevenue', 'billed', 'collected', 'outstanding', 'collectedToday']) assert.equal(res.body.data[key], null, key);

        assert.equal(typeof res.body.data.totalInvoices, 'number', 'invoice counts are still shown');
    }

    const pharmacy = await pharmacist.call('GET', '/pharmacy/summary');

    assert.equal(pharmacy.status, 200);
    assert.equal(pharmacy.body.data.revenueToday, null);
    assert.equal(typeof pharmacy.body.data.unitsSoldToday, 'number');

    const lab = await labTech.call('GET', '/lab/summary');

    assert.equal(lab.status, 200);
    assert.equal(lab.body.data.revenueToday, null);
});

test('a free follow-up needs no invoice of its own, and can sit on an invoice next to a paid line', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const person = await patient(admin, 'Zero');

    await app.prisma.doctorProfile.update({ where: { employeeId: doctor.id }, data: { consultationFee: 400 } });
    const paid = await visit(person.id, doctor.id, 3);
    const free = await visit(person.id, doctor.id, 0, { type: 'FOLLOW_UP' });
    const suggestions = (await admin.call('GET', `/billing/patients/${person.id}/billable`)).body.data.appointments;
    const line = item => ({ category: 'CONSULTATION', description: item.description, quantity: 1, unitPrice: Number(item.unitPrice), appointmentId: item.appointmentId });
    const freeLine = line(suggestions.find(item => item.appointmentId === free.id));
    const paidLine = line(suggestions.find(item => item.appointmentId === paid.id));

    assert.equal(freeLine.unitPrice, 0);
    assert.equal(paidLine.unitPrice, 400);

    const alone = await admin.call('POST', '/billing/invoices', { patientId: person.id, lines: [freeLine] });

    assert.equal(alone.status, 400, 'a zero-only invoice is refused');

    const together = await admin.call('POST', '/billing/invoices', { patientId: person.id, lines: [paidLine, freeLine] });

    assert.equal(together.status, 201, together.text);
    assert.equal(Number(together.body.data.total), 400);
});
