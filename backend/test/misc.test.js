const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

installFakePrisma({});

test('hospital day boundaries respect the time zone', () => {
    const { dayRangeInTimeZone } = freshRequire('../src/utils/time');

    // 20:00 UTC on 28 Nov is 01:30 on 29 Nov in India (UTC+5:30)
    const india = dayRangeInTimeZone(new Date('2026-11-28T20:00:00Z'), 'Asia/Kolkata');
    assert.equal(india.start.toISOString(), '2026-11-28T18:30:00.000Z');
    assert.equal(india.end.toISOString(), '2026-11-29T18:30:00.000Z');

    const utc = dayRangeInTimeZone(new Date('2026-11-28T20:00:00Z'), 'UTC');
    assert.equal(utc.start.toISOString(), '2026-11-28T00:00:00.000Z');

    // A daylight-saving day is 23 hours long
    const dst = dayRangeInTimeZone(new Date('2026-03-08T15:00:00Z'), 'America/New_York');
    assert.equal((dst.end - dst.start) / 3600000, 23);
});

test('invalid HOSPITAL_TIMEZONE falls back to UTC', () => {
    const { getHospitalTimeZone } = freshRequire('../src/utils/time');
    const saved = process.env.HOSPITAL_TIMEZONE;
    process.env.HOSPITAL_TIMEZONE = 'Not/AZone';
    try { assert.equal(getHospitalTimeZone(), 'UTC'); }
    finally { if (saved === undefined) delete process.env.HOSPITAL_TIMEZONE; else process.env.HOSPITAL_TIMEZONE = saved; }
});

test('scope helpers', () => {
    const { patientScopeFilter, canAccessAppointment } = freshRequire('../src/utils/scope');
    assert.deepEqual(patientScopeFilter({ role: 'X' }, 'ALL'), {});
    // a nurse's patients are those admitted to a ward the nurse is assigned to (tested in scope.test.js)
    assert.ok(patientScopeFilter({ role: 'NURSE', employeeId: 'e' }, 'ASSIGNED').admissions);
    assert.deepEqual(patientScopeFilter({ role: 'NURSE', employeeId: null }, 'ASSIGNED'), { id: { in: [] } });
    assert.deepEqual(patientScopeFilter({ role: 'PHARMACIST', employeeId: 'e' }, 'ASSIGNED'), { id: { in: [] } });
    assert.deepEqual(patientScopeFilter({ role: 'LAB_TECHNICIAN', employeeId: 'e' }, 'ASSIGNED'), { id: { in: [] } });
    assert.deepEqual(patientScopeFilter({ role: 'DOCTOR', employeeId: 'e' }, 'OWN'), { id: { in: [] } });
    assert.equal(canAccessAppointment({ employeeId: 'a' }, 'ASSIGNED', { doctorId: 'a' }), true);
    assert.equal(canAccessAppointment({ employeeId: 'a' }, 'ASSIGNED', { doctorId: 'b' }), false);
    assert.equal(canAccessAppointment({ employeeId: null }, 'ASSIGNED', { doctorId: null }), false);
    assert.equal(canAccessAppointment({}, 'OWN', { doctorId: 'a' }), false);
});

test('dashboard hides patient names and appointment counts from roles without access, and audits denials', async () => {
    const audits = [];
    let apptWhere = null;
    const hr = {
        id: '99999999-9999-4999-8999-999999999999', email: 'hr@example.com', displayName: 'HR',
        isActive: true, tokenVersion: 0, mustChangePassword: false, employeeId: null, employee: null,
        role: { key: 'HR_MANAGER', permissions: [{ scope: 'ALL', permission: { key: 'staff:read' } }] }
    };

    installFakePrisma({
        userAccount: { findUnique: async () => hr },
        patient: { count: async () => 5, findMany: async () => { throw new Error('must not be called'); } },
        employee: { count: async () => 2 },
        appointment: { count: async ({ where }) => { apptWhere = where; return 9; } },
        auditLog: { create: async ({ data }) => { audits.push(data); } }
    });

    const server = await startApp(freshRequire('../src/app'));
    const headers = {
        Authorization: `Bearer ${jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
            subject: hr.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
        })}`
    };

    try {
        const dashboard = await (await fetch(`${server.base}/api/dashboard`, { headers })).json();
        assert.deepEqual(dashboard.data.recentPatients, []);
        assert.equal(dashboard.data.todayAppointments, 0);
        assert.equal(apptWhere, null);

        const denied = await fetch(`${server.base}/api/patients`, { headers });
        assert.equal(denied.status, 403);
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.ok(audits.some(a => a.action === 'PERMISSION_DENIED' && a.actorRole === 'HR_MANAGER'));
    } finally { await server.close(); }
});

test('dashboard appointment count excludes cancelled and rescheduled', async () => {
    let apptWhere = null;
    const receptionist = {
        id: '88888888-8888-4888-8888-888888888888', email: 'r@example.com', displayName: 'R',
        isActive: true, tokenVersion: 0, mustChangePassword: false, employeeId: null, employee: null,
        role: { key: 'RECEPTIONIST', permissions: [
            { scope: 'ALL', permission: { key: 'appointments:read' } },
            { scope: 'ALL', permission: { key: 'patients:read' } }
        ] }
    };

    installFakePrisma({
        userAccount: { findUnique: async () => receptionist },
        patient: { count: async () => 1, findMany: async () => [{ id: 'p' }] },
        employee: { count: async () => 0 },
        appointment: { count: async ({ where }) => { apptWhere = where; return 3; } },
        auditLog: { create: async () => {} }
    });

    const server = await startApp(freshRequire('../src/app'));
    try {
        const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
            subject: receptionist.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
        });
        const body = await (await fetch(`${server.base}/api/dashboard`, { headers: { Authorization: `Bearer ${token}` } })).json();
        assert.equal(body.data.todayAppointments, 3);
        assert.deepEqual(apptWhere.status, { notIn: ['CANCELLED', 'RESCHEDULED'] });
        assert.equal(body.data.recentPatients.length, 1);
    } finally { await server.close(); }
});
