// Dashboard Nurse Duty Chart and Nurse Duty Scheduling endpoints against a real temporary SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startRealApp, uniq } = require('./sqlite-app-helper');

let app;

test.before(async () => {
    app = await startRealApp();
});

test.after(async () => {
    if (app) await app.close();
});

test('nurse duty chart: enforces access control and returns wards, shifts, and assignments', async () => {
    const admin = await app.admin();
    const nurse = await app.createNurse();
    const nurseUser = await app.createUser({ role: 'NURSE', employeeId: nurse.id });
    const nurseApi = await app.signIn(nurseUser.email);

    // Unauthenticated rejected
    assert.equal((await fetch(`${app.server.base}/api/dashboard/nurse-duty`)).status, 401);

    // Restricted PATIENT account (no permissions) rejected
    const patientEmail = `${uniq('pat')}@gmail.com`;
    const regRes = await fetch(`${app.server.base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            fullName: 'Test Patient',
            email: patientEmail,
            password: 'StrongPassword#123',
            confirmPassword: 'StrongPassword#123'
        })
    });
    assert.equal(regRes.status, 201, await regRes.text());
    const patientApi = await app.signIn(patientEmail, 'StrongPassword#123');
    assert.equal((await patientApi.call('GET', '/dashboard/nurse-duty')).status, 403);

    // Create a ward and assign the nurse to it
    const code = uniq('NW');
    const ward = (await admin.call('POST', '/admissions/wards', { code, name: `Ward ${code}`, type: 'GENERAL' })).body.data;
    assert.equal((await admin.call('POST', `/staff/nurses/${nurse.id}/wards`, { wardId: ward.id })).status, 201);

    // Nurse can view dashboard duty chart
    const view = await nurseApi.call('GET', '/dashboard/nurse-duty');
    assert.equal(view.status, 200, view.text);
    assert.match(view.body.data.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(['MORNING', 'EVENING', 'NIGHT'].includes(view.body.data.currentShift));
    assert.equal(view.body.data.shifts.length, 3);
    assert.ok(view.body.data.wards.some(w => w.id === ward.id));
    assert.ok(view.body.data.wardAssignments.some(wa => wa.wardId === ward.id && wa.nurse.id === nurse.id));
});

test('nurse duty scheduling: manual assign, duplicate protection, status update, re-assign after cancel, and generate', async () => {
    const admin = await app.admin();
    const nurse = await app.createNurse();
    const nurseApi = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: nurse.id })).email);

    const code = uniq('ND');
    const ward = (await admin.call('POST', '/admissions/wards', { code, name: `ICU ${code}`, type: 'ICU' })).body.data;
    assert.equal((await admin.call('POST', `/staff/nurses/${nurse.id}/wards`, { wardId: ward.id })).status, 201);

    // Enable available shifts for the nurse for auto-generation
    await app.prisma.nurseProfile.update({
        where: { employeeId: nurse.id },
        data: { availableShifts: ['MORNING', 'EVENING'] }
    });

    const date = '2026-12-20';

    // Nurse cannot assign or generate shifts
    assert.equal((await nurseApi.call('POST', '/staff/nurse-schedule', { employeeId: nurse.id, date, shiftType: 'MORNING', wardId: ward.id })).status, 403);

    // Admin assigns nurse manually
    const assigned = await admin.call('POST', '/staff/nurse-schedule', {
        employeeId: nurse.id,
        date,
        shiftType: 'MORNING',
        wardId: ward.id,
        note: 'Primary ICU coverage'
    });
    assert.equal(assigned.status, 201, assigned.text);
    assert.equal(assigned.body.data.status, 'SCHEDULED');

    // Duplicate non-cancelled shift rejected
    assert.equal((await admin.call('POST', '/staff/nurse-schedule', {
        employeeId: nurse.id,
        date,
        shiftType: 'MORNING',
        wardId: ward.id
    })).status, 409);

    // Dashboard duty chart for that date shows the assignment
    const chart = await admin.call('GET', `/dashboard/nurse-duty?date=${date}&wardId=${ward.id}`);
    assert.equal(chart.status, 200, chart.text);
    assert.equal(chart.body.data.assignments.length, 1);
    assert.equal(chart.body.data.assignments[0].employee.id, nurse.id);
    assert.equal(chart.body.data.assignments[0].shiftType, 'MORNING');

    // Mark completed, then cancelled
    const shiftId = assigned.body.data.id;
    const completed = await admin.call('PATCH', `/staff/nurse-schedule/${shiftId}`, { status: 'COMPLETED' });
    assert.equal(completed.status, 200);
    assert.equal(completed.body.data.status, 'COMPLETED');

    const cancelled = await admin.call('PATCH', `/staff/nurse-schedule/${shiftId}`, { status: 'CANCELLED' });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.status, 'CANCELLED');

    // Cancelled shifts are omitted from the dashboard chart
    const afterCancel = await admin.call('GET', `/dashboard/nurse-duty?date=${date}&wardId=${ward.id}`);
    assert.equal(afterCancel.body.data.assignments.length, 0);

    // Re-assigning or generating after cancel succeeds cleanly (upserts cancelled row)
    const generated = await admin.call('POST', '/staff/nurse-schedule/generate', {
        from: date,
        to: date,
        nursesPerShift: 1,
        wardId: ward.id
    });
    assert.equal(generated.status, 201, generated.text);
    assert.ok(generated.body.data.created >= 1);

    const afterGen = await admin.call('GET', `/dashboard/nurse-duty?date=${date}&wardId=${ward.id}`);
    assert.ok(afterGen.body.data.assignments.length >= 1);
});
