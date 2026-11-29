// Low-stock and expiry filters on the medicine list, and sign-in checks for the newest routes.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const U = n => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
const DAY = 86400000;
const inDays = n => new Date(Date.now() + n * DAY);

const medicine = (id, name, batches, reorderLevel = 10) => ({ id, name, genericName: null, strength: null, form: 'TABLET', manufacturer: null, sellingPrice: 1, reorderLevel, isActive: true, category: null, batches });
const batch = (id, quantity, days) => ({ id, batchNumber: `B${id}`, quantity, expiryDate: inDays(days) });

const MEDICINES = [
    medicine('m1', 'Healthy', [batch('b1', 100, 400)]),
    medicine('m2', 'LowStock', [batch('b2', 5, 400)]),
    medicine('m3', 'OutOfStock', []),
    medicine('m4', 'ExpiringSoon', [batch('b4', 50, 30), batch('b5', 50, 400)]),
    medicine('m5', 'AlreadyExpired', [batch('b6', 20, -5), batch('b7', 60, 400)])
];

async function boot() {
    const user = {
        id: U(1), email: 'p@example.com', displayName: 'Pharmacist', isActive: true, tokenVersion: 0, mustChangePassword: false, employeeId: null, employee: null,
        role: { key: 'PHARMACIST', permissions: [{ scope: 'ALL', permission: { key: 'pharmacy:read' } }] }
    };

    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async () => {} },
        medicine: { findMany: async () => MEDICINES }
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
    const names = async query => ((await (await fetch(`${server.base}/api/pharmacy/medicines${query}`, { headers: { Authorization: `Bearer ${token}` } })).json()).data || []).map(item => item.name).sort();

    return { server, names };
}

test('pharmacy: stock and expiry filters', async () => {
    const { server, names } = await boot();
    try {
        assert.deepEqual(await names(''), ['AlreadyExpired', 'ExpiringSoon', 'Healthy', 'LowStock', 'OutOfStock']);
        assert.deepEqual(await names('?status=LOW'), ['LowStock', 'OutOfStock'], 'low or out of stock');
        assert.deepEqual(await names('?status=OUT'), ['OutOfStock']);
        assert.deepEqual(await names('?status=NEAR_EXPIRY'), ['ExpiringSoon'], 'a batch expiring within 60 days');
        assert.deepEqual(await names('?status=EXPIRED'), ['AlreadyExpired'], 'a batch already past its date');
    } finally { await server.close(); }
});

test('every route added in Phase 1 requires a sign-in', async () => {
    installFakePrisma({});
    const server = await startApp(freshRequire('../src/app'));

    try {
        const reads = ['/audit', '/audit/filters', '/audit/export', '/auth/sessions', '/staff/accounts', '/staff/wards', `/staff/nurses/${U(5)}/wards`,
            `/emr/patients/${U(5)}/vitals`, `/emr/patients/${U(5)}/history`, `/documents/patient/${U(5)}/summary`, '/dashboard/hospital'];

        for (const path of reads) assert.equal((await fetch(`${server.base}/api${path}`)).status, 401, `GET ${path}`);

        const writes = [['POST', '/auth/sessions/revoke-others'], ['DELETE', `/auth/sessions/${U(5)}`], ['POST', `/staff/${U(5)}/account`], ['PATCH', `/staff/accounts/${U(5)}`],
            ['POST', `/staff/accounts/${U(5)}/reset-password`], ['POST', `/staff/accounts/${U(5)}/revoke-sessions`], ['POST', `/staff/nurses/${U(5)}/wards`],
            ['POST', `/staff/nurses/${U(5)}/wards/${U(6)}/end`], ['POST', `/emr/patients/${U(5)}/vitals`], ['POST', `/emr/patients/${U(5)}/history`]];

        for (const [method, path] of writes) {
            const res = await fetch(`${server.base}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'DELETE' ? undefined : '{}' });

            assert.equal(res.status, 401, `${method} ${path}`);
        }
    } finally { await server.close(); }
});
