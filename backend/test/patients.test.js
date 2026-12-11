const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const DOCTOR_EMPLOYEE_ID = '22222222-2222-4222-8222-222222222222';

function tokenFor(userId) {
    return jwt.sign(
        { tokenVersion: 0 },
        process.env.JWT_ACCESS_SECRET,
        {
            subject: userId,
            expiresIn: '5m',
            issuer: 'medicare-hms-v2',
            audience: 'medicare-hms-client'
        }
    );
}

function makeUser({ id, role, employeeId = null, permissions }) {
    return {
        id,
        email: `${role}@example.com`,
        displayName: role,
        isActive: true,
        tokenVersion: 0,
        mustChangePassword: false,
        employeeId,
        employee: employeeId ? { status: 'ACTIVE' } : null,
        role: {
            key: role,
            permissions: Object.entries(permissions).map(([key, scope]) => ({
                scope,
                permission: { key }
            }))
        }
    };
}

async function setup(users) {
    const calls = { findMany: [], findFirst: [], audits: [] };

    const prisma = {
        userAccount: {
            findUnique: async ({ where }) => users.find(u => u.id === where.id) || null
        },
        patient: {
            findMany: async args => { calls.findMany.push(args); return []; },
            count: async () => 0,
            findFirst: async args => { calls.findFirst.push(args); return null; },
            create: async ({ data }) => ({ id: 'p1', ...data })
        },
        auditLog: { create: async ({ data }) => { calls.audits.push(data); } },
        $transaction: async ops => Promise.all(ops)
    };

    installFakePrisma(prisma);
    const server = await startApp(freshRequire('../src/app'));

    return { calls, server };
}

function api(server, token) {
    return (path, options = {}) => fetch(`${server.base}${path}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
        }
    });
}

const receptionist = makeUser({
    id: '33333333-3333-4333-8333-333333333333',
    role: 'RECEPTIONIST',
    permissions: { 'patients:read': 'ALL', 'patients:create': 'ALL' }
});

const doctor = makeUser({
    id: '44444444-4444-4444-8444-444444444444',
    role: 'DOCTOR',
    employeeId: DOCTOR_EMPLOYEE_ID,
    permissions: { 'patients:read': 'ASSIGNED', 'patients:update': 'ASSIGNED' }
});

const nurse = makeUser({
    id: '55555555-5555-4555-8555-555555555555',
    role: 'NURSE',
    employeeId: '66666666-6666-4666-8666-666666666666',
    permissions: { 'patients:read': 'ASSIGNED' }
});

test('ALL scope lists without a record filter and writes an audit row', async () => {
    const { calls, server } = await setup([receptionist]);
    try {
        const response = await api(server, tokenFor(receptionist.id))('/api/patients');
        assert.equal(response.status, 200);
        assert.deepEqual(calls.findMany[0].where, { archivedAt: null });
        assert.ok(calls.audits.some(a => a.action === 'PATIENT_LIST' && a.actorRole === 'RECEPTIONIST'));
    } finally { await server.close(); }
});

test('doctor ASSIGNED scope filters to the doctor\'s own patients', async () => {
    const { calls, server } = await setup([doctor]);
    try {
        await api(server, tokenFor(doctor.id))('/api/patients');
        const where = JSON.stringify(calls.findMany[0].where);
        assert.ok(where.includes(DOCTOR_EMPLOYEE_ID));
        assert.ok(where.includes('primaryDoctorId'));
        assert.ok(where.includes('appointments'));
    } finally { await server.close(); }
});

test('nurse ASSIGNED scope is limited to patients admitted to the current wards of the nurse', async () => {
    const { calls, server } = await setup([nurse]);
    try {
        await api(server, tokenFor(nurse.id))('/api/patients');
        const text = JSON.stringify(calls.findMany[0].where.AND);
        assert.ok(text.includes('"admissions"') && text.includes('"nurses"') && text.includes(nurse.employeeId), text);
        assert.ok(!text.includes('"in":[]'), 'not the match-nothing filter now that the rule exists');
    } finally { await server.close(); }
});

test('a nurse account without an employee record sees no patients', async () => {
    const orphan = { ...nurse, employeeId: null, employee: null };
    const { calls, server } = await setup([orphan]);
    try {
        await api(server, tokenFor(orphan.id))('/api/patients');
        assert.deepEqual(calls.findMany[0].where.AND, [{ id: { in: [] } }]);
    } finally { await server.close(); }
});

test('record outside the caller\'s scope returns 404 and is not audited as viewed', async () => {
    const { calls, server } = await setup([doctor]);
    try {
        const id = '77777777-7777-4777-8777-777777777777';
        const response = await api(server, tokenFor(doctor.id))(`/api/patients/${id}`);
        assert.equal(response.status, 404);
        assert.ok(!calls.audits.some(a => a.action === 'PATIENT_VIEW'));
    } finally { await server.close(); }
});

test('malformed id is rejected before the database', async () => {
    const { calls, server } = await setup([receptionist]);
    try {
        const response = await api(server, tokenFor(receptionist.id))('/api/patients/not-a-uuid');
        assert.equal(response.status, 400);
        assert.equal(calls.findFirst.length, 0);
    } finally { await server.close(); }
});

test('missing permission returns 403', async () => {
    const { server } = await setup([doctor]);
    try {
        const response = await api(server, tokenFor(doctor.id))('/api/patients', {
            method: 'POST',
            body: JSON.stringify({ firstName: 'A', lastName: 'B' })
        });
        assert.equal(response.status, 403);
    } finally { await server.close(); }
});

test('list query is validated', async () => {
    const { server } = await setup([receptionist]);
    try {
        const response = await api(server, tokenFor(receptionist.id))('/api/patients?limit=9999');
        assert.equal(response.status, 400);
    } finally { await server.close(); }
});

test('patient validation: future birth date, bad names, non-10-digit phone, and non-gmail email are rejected', async () => {
    const { server } = await setup([receptionist]);
    try {
        const call = api(server, tokenFor(receptionist.id));
        const future = await call('/api/patients', {
            method: 'POST',
            body: JSON.stringify({ firstName: 'A', lastName: 'B', dateOfBirth: '2999-01-01' })
        });
        assert.equal(future.status, 400);

        for (const bad of [
            { firstName: 'John123', lastName: 'Doe' },
            { firstName: 'John', lastName: 'Doe@1' },
            { firstName: 'John', lastName: 'Doe', emergencyContactName: 'Jane 99' },
            { firstName: 'John', lastName: 'Doe', phone: 'call me' },
            { firstName: 'John', lastName: 'Doe', phone: '+91 98765 43210' },
            { firstName: 'John', lastName: 'Doe', phone: '12345' },
            { firstName: 'John', lastName: 'Doe', phone: '98765432101' },
            { firstName: 'John', lastName: 'Doe', email: 'shrikar@shrikar.me' },
            { firstName: 'John', lastName: 'Doe', email: 'shrikar@shrikar.com' }
        ]) {
            const res = await call('/api/patients', { method: 'POST', body: JSON.stringify(bad) });
            assert.equal(res.status, 400, JSON.stringify(bad));
        }

        const ok = await call('/api/patients', {
            method: 'POST',
            body: JSON.stringify({ firstName: 'Asha', lastName: 'Rao', dateOfBirth: '1990-05-01', phone: '9876543210', email: 'asha.rao@gmail.com' })
        });
        assert.equal(ok.status, 201);
    } finally { await server.close(); }
});
