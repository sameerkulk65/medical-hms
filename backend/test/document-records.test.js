// Patient record checklist: counts per record type, grouped listing, permissions.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const UID = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

function makeUser(role, permissions) {
    return {
        id: UID(1), email: 'u@example.com', displayName: 'Test User', isActive: true, tokenVersion: 0,
        mustChangePassword: false, employeeId: null, employee: null,
        role: { key: role, permissions: permissions.map(key => ({ scope: 'ALL', permission: { key } })) }
    };
}

async function boot(user, { counts = {}, patientExists = true, seen = {} } = {}) {
    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async () => {} },
        patient: { findUnique: async () => (patientExists ? { id: UID(2) } : null), findFirst: async () => ({ id: UID(2) }) },
        patientDocument: {
            count: async ({ where }) => {
                if (where.document && typeof where.document.category === 'string' && where.document.status === 'AVAILABLE') return counts[where.document.category] || 0;
                seen.listWhere = where;

                return 0;
            },
            findMany: async ({ where }) => { seen.listWhere = where; return []; }
        }
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
    const call = path => fetch(`${server.base}/api/documents${path}`, { headers: { Authorization: `Bearer ${token}` } });

    return { server, call, seen };
}

test('records: the ten required record types are all covered by real categories', () => {
    const service = freshRequire('../src/modules/documents/documents.service');
    const required = ['registration', 'admission', 'discharge', 'prescription', 'lab', 'medical', 'consent', 'insurance', 'previous'];

    for (const key of required) assert.ok(service.RECORD_TYPES.some(type => type.key === key), key);

    for (const type of service.RECORD_TYPES) {
        for (const category of type.categories) assert.ok(service.CATEGORIES.includes(category), `${type.key} -> ${category}`);
    }

    const labels = Object.fromEntries(service.listCategories().map(item => [item.value, item.label]));
    assert.equal(labels.PATIENT_ID, 'Patient registration / identification');
    assert.equal(labels.SCANNED_RECORD, 'Previous medical record (scanned)');
    assert.equal(labels.CONSENT_FORM, 'Consent form');
});

test('records: a clinician sees counts per record type, without insurance', async () => {
    const { server, call } = await boot(makeUser('DOC', ['reports:read', 'reports:upload', 'admissions:read', 'discharge:read', 'lab:read', 'prescriptions:read']), {
        counts: { PATIENT_ID: 1, ADMISSION_FORM: 2, ADMISSION_CARD: 1, PRESCRIPTION: 4, LAB_DOCUMENT: 3, CONSENT_FORM: 1, INSURANCE_CLAIM: 9 }
    });

    try {
        const res = await call(`/patient/${UID(2)}/summary`);
        const body = await res.json();
        const byKey = Object.fromEntries(body.data.types.map(type => [type.key, type]));

        assert.equal(res.status, 200);
        assert.equal(byKey.registration.count, 1);
        assert.equal(byKey.admission.count, 3, 'admission form and card are one record type');
        assert.equal(byKey.prescription.count, 4);
        assert.equal(byKey.lab.count, 3);
        assert.equal(byKey.consent.count, 1);
        assert.equal(byKey.insurance, undefined, 'a role without insurance:read never sees insurance documents or their count');
        assert.equal(body.data.total, 1 + 3 + 4 + 3 + 1);
        assert.ok(byKey.consent.uploadCategories.includes('CONSENT_FORM'));
    } finally { await server.close(); }
});

test('records: insurance staff see only insurance documents, and read-only roles cannot upload', async () => {
    let ctx = await boot(makeUser('ACC', ['insurance:read']), { counts: { INSURANCE_DOCUMENT: 2, INSURANCE_APPROVAL: 1, PRESCRIPTION: 5 } });

    try {
        const body = await (await ctx.call(`/patient/${UID(2)}/summary`)).json();

        assert.deepEqual(body.data.types.map(type => type.key), ['insurance']);
        assert.equal(body.data.types[0].count, 3);
        assert.deepEqual(body.data.types[0].uploadCategories, [], 'read-only: no upload categories');
    } finally { await ctx.server.close(); }
});

test('records: no document permission, or an unknown patient, is refused', async () => {
    let ctx = await boot(makeUser('X', ['patients:read']));

    try {
        assert.equal((await ctx.call(`/patient/${UID(2)}/summary`)).status, 403);
        assert.equal((await ctx.call(`/patient/${UID(2)}?categories=PRESCRIPTION`)).status, 403);
    } finally { await ctx.server.close(); }

    ctx = await boot(makeUser('D', ['reports:read']), { patientExists: false });

    try {
        assert.equal((await ctx.call(`/patient/${UID(2)}/summary`)).status, 404);
        assert.equal((await ctx.call('/patient/not-a-uuid/summary')).status, 400);
    } finally { await ctx.server.close(); }
});

test('records: a grouped listing is limited to the categories the caller may read', async () => {
    const seen = {};
    const ctx = await boot(makeUser('D', ['reports:read', 'discharge:read']), { seen });

    try {
        // ADMISSION_FORM needs reports:read (allowed), INSURANCE_CLAIM needs insurance:read (not allowed)
        let res = await ctx.call(`/patient/${UID(2)}?categories=ADMISSION_FORM,INSURANCE_CLAIM,NOT_A_CATEGORY`);
        assert.equal(res.status, 200);
        assert.deepEqual(seen.listWhere.document.category, { in: ['ADMISSION_FORM'] });

        // only forbidden categories asked for: refused, not silently widened
        res = await ctx.call(`/patient/${UID(2)}?categories=INSURANCE_CLAIM,INSURANCE_DOCUMENT`);
        assert.equal(res.status, 403);

        // no filter: every readable category, never an insurance one
        res = await ctx.call(`/patient/${UID(2)}`);
        assert.equal(res.status, 200);
        assert.ok(!seen.listWhere.document.category.in.some(category => category.startsWith('INSURANCE')));
    } finally { await ctx.server.close(); }
});

test('records: the hospital header endpoint needs a sign-in and returns no secrets', async () => {
    installFakePrisma({ hospitalSettings: { findFirst: async () => ({ name: 'Test Hospital', address: '1 Road', phone: '123' }) } });
    let server = await startApp(freshRequire('../src/app'));

    try {
        assert.equal((await fetch(`${server.base}/api/dashboard/hospital`)).status, 401);
    } finally { await server.close(); }

    const user = makeUser('D', ['patients:read']);

    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async () => {} },
        hospitalSettings: { findFirst: async () => ({ name: 'Test Hospital', address: '1 Road', phone: '123' }) }
    });
    server = await startApp(freshRequire('../src/app'));

    try {
        const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
        const body = await (await fetch(`${server.base}/api/dashboard/hospital`, { headers: { Authorization: `Bearer ${token}` } })).json();

        assert.deepEqual(body.data, { name: 'Test Hospital', address: '1 Road', phone: '123' });
    } finally { await server.close(); }
});

test('dynamic document categories: list, add, rename, remove and restore', async () => {
    const user = makeUser('DOC', ['reports:read', 'reports:upload']);
    const store = [
        { id: '1', key: 'MEDICAL_REPORT', label: 'Medical report', baseCategory: 'MEDICAL_REPORT', sortOrder: 0, isBuiltIn: true, isActive: true },
        { id: '2', key: 'OTHER', label: 'Other medical document', baseCategory: 'OTHER', sortOrder: 1, isBuiltIn: true, isActive: true }
    ];

    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async () => {} },
        patientDocument: { count: async () => 0 },
        patientDocumentCategory: {
            findMany: async () => [...store].sort((a, b) => a.sortOrder - b.sortOrder),
            create: async ({ data }) => {
                const row = { id: String(store.length + 1), ...data };
                store.push(row);
                return row;
            },
            update: async ({ where, data }) => {
                const row = store.find(item => item.key === where.key);
                Object.assign(row, data);
                return row;
            },
            delete: async ({ where }) => {
                const idx = store.findIndex(item => item.key === where.key);
                return store.splice(idx, 1)[0];
            }
        }
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
    const req = (method, path, body) => fetch(`${server.base}/api/documents${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined
    });

    try {
        const added = await req('POST', '/categories', { label: 'Vaccination Card' });
        const addedBody = await added.json();

        assert.equal(added.status, 201);
        assert.equal(addedBody.data.value, 'CUSTOM_VACCINATION_CARD');

        const renamed = await req('PATCH', '/categories/CUSTOM_VACCINATION_CARD', { label: 'Immunization Card' });
        assert.equal(renamed.status, 200);
        assert.equal((await renamed.json()).data.label, 'Immunization Card');

        const removedBuiltIn = await req('DELETE', '/categories/OTHER');
        assert.equal(removedBuiltIn.status, 200);
        assert.equal(store.find(item => item.key === 'OTHER').isActive, false);

        const activeOnly = await (await req('GET', '/categories')).json();
        assert.deepEqual(activeOnly.data.map(item => item.value), ['MEDICAL_REPORT', 'CUSTOM_VACCINATION_CARD']);

        const restored = await req('PATCH', '/categories/OTHER', { isActive: true });
        assert.equal(restored.status, 200);
        assert.equal(store.find(item => item.key === 'OTHER').isActive, true);

        const deletedCustom = await req('DELETE', '/categories/CUSTOM_VACCINATION_CARD');
        assert.equal(deletedCustom.status, 200);
        assert.equal(store.some(item => item.key === 'CUSTOM_VACCINATION_CARD'), false);
    } finally {
        await server.close();
    }
});
