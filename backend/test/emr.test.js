// Vital signs and medical history: permissions, scope, validation, audit.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const U = n => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
const PATIENT = U(2);
const OTHER_PATIENT = U(3);

function account(role, perms, employeeId = null) {
    return {
        id: U(1), email: 'u@example.com', displayName: 'Test User', isActive: true, tokenVersion: 0, mustChangePassword: false,
        employeeId, employee: employeeId ? { status: 'ACTIVE' } : null,
        role: { key: role, permissions: perms.map(([key, scope]) => ({ scope: scope || 'ALL', permission: { key } })) }
    };
}

async function boot(user, { openAdmission = false } = {}) {
    const state = { audits: [], vitals: [], history: [], patientWhere: [], vitalQuery: null };

    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async ({ data }) => { state.audits.push(data); } },
        patient: {
            // Only PATIENT is "in scope" for this caller; the fake records what filter was applied.
            findFirst: async ({ where }) => { state.patientWhere.push(where); return where.id === PATIENT ? { id: PATIENT } : null; }
        },
        admission: { findFirst: async ({ where }) => (openAdmission && where.patientId === PATIENT ? { id: where.id } : null) },
        vitalSign: {
            findMany: async args => { state.vitalQuery = args; return state.vitals; },
            create: async ({ data }) => { const row = { id: U(50), recordedAt: new Date(), recordedBy: { displayName: 'Test User' }, ...data }; state.vitals.push(row); return row; }
        },
        medicalHistoryEntry: {
            findMany: async () => state.history,
            create: async ({ data }) => { const row = { id: U(60), createdAt: new Date(), recordedBy: { displayName: 'Test User' }, ...data }; state.history.push(row); return row; }
        }
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
    const call = (method, path, body) => fetch(`${server.base}/api/emr${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
    });

    return { server, call, state };
}

const NURSE = () => account('NURSE', [['reports:read', 'ASSIGNED'], ['vitals:record', 'ASSIGNED']], U(300));
const DOCTOR = () => account('DOCTOR', [['reports:read', 'ASSIGNED'], ['vitals:record', 'ASSIGNED'], ['medical_history:write', 'ASSIGNED']], U(301));

test('emr: reception and billing roles cannot read or write clinical records', async () => {
    const { server, call } = await boot(account('RECEPTIONIST', [['patients:read']]));
    try {
        for (const [method, path, body] of [
            ['GET', `/patients/${PATIENT}/vitals`], ['POST', `/patients/${PATIENT}/vitals`, { pulse: 70 }],
            ['GET', `/patients/${PATIENT}/history`], ['POST', `/patients/${PATIENT}/history`, { type: 'ALLERGY', title: 'x' }]
        ]) assert.equal((await call(method, path, body)).status, 403, `${method} ${path}`);
    } finally { await server.close(); }
});

test('emr: unauthenticated requests are refused', async () => {
    installFakePrisma({});
    const server = await startApp(freshRequire('../src/app'));
    try {
        assert.equal((await fetch(`${server.base}/api/emr/patients/${PATIENT}/vitals`)).status, 401);
    } finally { await server.close(); }
});

test('emr: a read-only clinician can view but not record; an unknown patient looks missing', async () => {
    const lab = account('LAB_TECHNICIAN', [['reports:read', 'ALL']], U(302));
    const { server, call, state } = await boot(lab);
    try {
        assert.equal((await call('GET', `/patients/${PATIENT}/vitals`)).status, 200);
        assert.equal((await call('GET', `/patients/${PATIENT}/history`)).status, 200);
        assert.equal((await call('POST', `/patients/${PATIENT}/vitals`, { pulse: 70 })).status, 403, 'no vitals:record');
        assert.equal((await call('POST', `/patients/${PATIENT}/history`, { type: 'OTHER', title: 'x' })).status, 403, 'no medical_history:write');
        assert.equal((await call('GET', `/patients/${OTHER_PATIENT}/vitals`)).status, 404, 'out of scope looks missing');
        assert.equal(state.vitals.length, 0);
    } finally { await server.close(); }
});

test('emr: roles whose ASSIGNED rule is not built yet see no patients', async () => {
    const { server, call } = await boot(account('LAB_TECHNICIAN', [['reports:read', 'ASSIGNED']], U(302)));
    try {
        assert.equal((await call('GET', `/patients/${PATIENT}/vitals`)).status, 404);
    } finally { await server.close(); }
});

test('emr: ASSIGNED scope applies the patient scope filter; ALL does not; archived patients are excluded', async () => {
    let ctx = await boot(DOCTOR());
    try {
        await ctx.call('GET', `/patients/${PATIENT}/vitals`);
        const where = ctx.state.patientWhere[0];
        assert.equal(where.archivedAt, null);
        assert.ok(where.OR, 'the doctor patient filter was applied');
    } finally { await ctx.server.close(); }

    ctx = await boot(NURSE());
    try {
        await ctx.call('GET', `/patients/${PATIENT}/vitals`);
        assert.ok(JSON.stringify(ctx.state.patientWhere[0]).includes('"nurses"'), 'the nurse ward filter was applied');
    } finally { await ctx.server.close(); }

    ctx = await boot(account('SA', [['reports:read', 'ALL']]));
    try {
        await ctx.call('GET', `/patients/${PATIENT}/vitals`);
        assert.deepEqual(ctx.state.patientWhere[0], { id: PATIENT, archivedAt: null });
    } finally { await ctx.server.close(); }

    ctx = await boot(account('X', [['reports:read', 'OWN']]));
    try {
        assert.equal((await ctx.call('GET', `/patients/${PATIENT}/vitals`)).status, 404, 'an OWN scope never reaches patient records');
    } finally { await ctx.server.close(); }
});

test('emr: recording vitals stores them, computes screening flags and audits without the values', async () => {
    const { server, call, state } = await boot(NURSE());
    try {
        const res = await call('POST', `/patients/${PATIENT}/vitals`, { pulse: 112, systolic: 150, diastolic: 95, spo2: 90, temperatureC: 38.46, respiratoryRate: 18, note: 'after walking' });
        const body = await res.json();

        assert.equal(res.status, 201);
        assert.deepEqual(body.data.flags.sort(), ['FEVER', 'HIGH_BLOOD_PRESSURE', 'HIGH_PULSE', 'LOW_OXYGEN']);
        assert.equal(body.data.temperatureC, 38.5, 'one decimal');
        assert.equal(state.vitals[0].recordedById, U(1), 'recorded by the signed-in user, not a client value');
        assert.equal(state.vitals[0].patientId, PATIENT);

        const entry = state.audits.find(a => a.action === 'VITALS_RECORD');
        assert.ok(entry && entry.entityId === PATIENT);
        assert.ok(!/112|150|38|after walking/.test(JSON.stringify(entry)), 'clinical values are not written to the audit log');
    } finally { await server.close(); }
});

test('emr: vitals validation', async () => {
    const { server, call, state } = await boot(NURSE());
    const url = `/patients/${PATIENT}/vitals`;
    try {
        assert.equal((await call('POST', url, {})).status, 400, 'nothing measured');
        assert.equal((await call('POST', url, { note: 'only a note' })).status, 400);
        assert.equal((await call('POST', url, { systolic: 120 })).status, 400, 'one blood pressure value');
        assert.equal((await call('POST', url, { systolic: 80, diastolic: 90 })).status, 400, 'systolic below diastolic');
        assert.equal((await call('POST', url, { pulse: 400 })).status, 400);
        assert.equal((await call('POST', url, { spo2: 120 })).status, 400);
        assert.equal((await call('POST', url, { temperatureC: 60 })).status, 400);
        assert.equal((await call('POST', url, { pulse: 70, patientId: OTHER_PATIENT })).status, 400, 'unknown fields are rejected');
        assert.equal((await call('POST', url, { pulse: 70, recordedAt: '2020-01-01' })).status, 400, 'the time is set by the server');
        assert.equal((await call('POST', url, { pulse: 70, admissionId: U(9) })).status, 400, 'admission is not an open admission of this patient');
        assert.equal((await call('POST', '/patients/not-a-uuid/vitals', { pulse: 70 })).status, 400);
        assert.equal(state.vitals.length, 0, 'nothing stored by any refused request');

        assert.equal((await call('POST', url, { pulse: 70 })).status, 201);
        assert.deepEqual((await (await call('POST', url, { pulse: 72 })).json()).data.flags, []);
    } finally { await server.close(); }
});

test('emr: a vital sign can be linked to an open admission of the same patient', async () => {
    const { server, call, state } = await boot(NURSE(), { openAdmission: true });
    try {
        const res = await call('POST', `/patients/${PATIENT}/vitals`, { pulse: 70, admissionId: U(9) });
        assert.equal(res.status, 201);
        assert.equal(state.vitals[0].admissionId, U(9));
    } finally { await server.close(); }
});

test('emr: medical history is added by those who may write it, with validation, and is append-only', async () => {
    const { server, call, state } = await boot(DOCTOR());
    const url = `/patients/${PATIENT}/history`;
    try {
        const res = await call('POST', url, { type: 'ALLERGY', title: 'Penicillin', description: 'Rash', onsetDate: '2020-05-01' });
        assert.equal(res.status, 201);
        assert.equal(state.history[0].recordedById, U(1));
        assert.equal(state.history[0].onsetDate.toISOString(), '2020-05-01T00:00:00.000Z');
        assert.ok(!/Penicillin|Rash/.test(JSON.stringify(state.audits.find(a => a.action === 'HISTORY_ADD'))), 'content not in the audit log');

        assert.equal((await call('POST', url, { type: 'NOPE', title: 'x' })).status, 400);
        assert.equal((await call('POST', url, { type: 'OTHER', title: '' })).status, 400);
        assert.equal((await call('POST', url, { type: 'OTHER', title: 'x', onsetDate: '2999-01-01' })).status, 400, 'future date');
        assert.equal((await call('POST', url, { type: 'OTHER', title: 'x', recordedById: U(5) })).status, 400);
        assert.equal((await call('GET', `${url}?type=NOPE`)).status, 400);

        const list = await (await call('GET', url)).json();
        assert.equal(list.data.length, 1);

        for (const method of ['PUT', 'PATCH', 'DELETE']) {
            const attempt = await call(method, `${url}/${U(60)}`, {});
            assert.ok(![200, 204].includes(attempt.status), `${method} must not exist`);
        }
    } finally { await server.close(); }
});

test('emr: screening flag thresholds', () => {
    const { flagsFor } = freshRequire('../src/modules/emr/emr.service');

    assert.deepEqual(flagsFor({ temperatureC: 37.9 }), []);
    assert.deepEqual(flagsFor({ temperatureC: 38 }), ['FEVER']);
    assert.deepEqual(flagsFor({ temperatureC: 34.8 }), ['LOW_TEMPERATURE']);
    assert.deepEqual(flagsFor({ spo2: 92 }), []);
    assert.deepEqual(flagsFor({ spo2: 91 }), ['LOW_OXYGEN']);
    assert.deepEqual(flagsFor({ pulse: 101 }), ['HIGH_PULSE']);
    assert.deepEqual(flagsFor({ pulse: 49 }), ['LOW_PULSE']);
    assert.deepEqual(flagsFor({ systolic: 139, diastolic: 89 }), []);
    assert.deepEqual(flagsFor({ systolic: 140, diastolic: 80 }), ['HIGH_BLOOD_PRESSURE']);
    assert.deepEqual(flagsFor({ systolic: 130, diastolic: 120 }), ['HYPERTENSIVE_CRISIS']);
    assert.deepEqual(flagsFor({ systolic: 85, diastolic: 55 }), ['LOW_BLOOD_PRESSURE']);
    assert.deepEqual(flagsFor({ respiratoryRate: 25 }), ['HIGH_RESPIRATORY_RATE']);
    assert.deepEqual(flagsFor({ respiratoryRate: 9 }), ['LOW_RESPIRATORY_RATE']);
});
