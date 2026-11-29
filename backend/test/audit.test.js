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

// `rows` is the fake audit table. findMany/count honour a small subset of the
// filters so the tests can check what the service asked the database for.
async function boot(user, rows = [], seen = {}) {
    const written = [];

    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: {
            create: async ({ data }) => { written.push(data); },
            findMany: async args => { seen.findMany = args; return rows.slice(0, args.take); },
            count: async args => { seen.count = args; return rows.length; },
            findUnique: async ({ where }) => rows.find(row => row.id === where.id) || null,
            groupBy: async args => (args.by[0] === 'action' ? [{ action: 'LOGIN' }, { action: 'LOGIN_FAILED' }] : [{ entityType: 'UserAccount' }])
        }
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
        subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
    });
    const call = path => fetch(`${server.base}/api/audit${path}`, { headers: { Authorization: `Bearer ${token}` } });

    return { server, call, written };
}

const entry = (n, extra = {}) => ({
    id: UID(n), actorId: UID(1), actorName: 'Admin', actorRole: 'SUPER_ADMIN', action: 'LOGIN', entityType: 'UserAccount',
    entityId: UID(1), summary: 'Signed in', ipAddress: '127.0.0.1', createdAt: new Date('2026-11-29T10:00:00Z'), ...extra
});

test('audit: roles without audit:read are refused on every route', async () => {
    const { server, call } = await boot(makeUser('DOCTOR', ['patients:read']), [entry(2)]);
    try {
        for (const path of ['', '/filters', '/export', `/${UID(2)}`]) {
            const res = await call(path);
            assert.equal(res.status, 403, `GET /audit${path}`);
        }
    } finally { await server.close(); }
});

test('audit: unauthenticated requests are refused', async () => {
    installFakePrisma({});
    const server = await startApp(freshRequire('../src/app'));
    try {
        const res = await fetch(`${server.base}/api/audit`);
        assert.equal(res.status, 401);
    } finally { await server.close(); }
});

test('audit: list is paginated, newest first, and does not expose before/after', async () => {
    const seen = {};
    const rows = [entry(2), entry(3)];
    const { server, call } = await boot(makeUser('SUPER_ADMIN', ['audit:read']), rows, seen);
    try {
        const res = await call('?page=2&limit=10');
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.equal(body.data.length, 2);
        assert.deepEqual(body.pagination, { page: 2, limit: 10, total: 2, pages: 1 });
        assert.equal(seen.findMany.skip, 10);
        assert.equal(seen.findMany.take, 10);
        assert.deepEqual(seen.findMany.orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
        assert.equal(seen.findMany.select.before, undefined);
        assert.equal(seen.findMany.select.after, undefined);
    } finally { await server.close(); }
});

test('audit: filters become a database where clause', async () => {
    const seen = {};
    const { server, call } = await boot(makeUser('HOSPITAL_ADMIN', ['audit:read']), [], seen);
    try {
        const res = await call(`?action=LOGIN_FAILED&entityType=UserAccount&actorId=${UID(4)}&q=ann&from=2026-11-01&to=2026-11-30`);
        assert.equal(res.status, 200);
        const where = seen.findMany.where;
        assert.equal(where.action, 'LOGIN_FAILED');
        assert.equal(where.entityType, 'UserAccount');
        assert.equal(where.actorId, UID(4));
        assert.equal(where.OR.length, 3);
        assert.ok(where.createdAt.gte instanceof Date && where.createdAt.lte instanceof Date);
        assert.ok(where.createdAt.gte < where.createdAt.lte);
        // the "to" day is included in full
        assert.ok(where.createdAt.lte.getTime() - where.createdAt.gte.getTime() > 29 * 24 * 3600 * 1000);
    } finally { await server.close(); }
});

test('audit: bad filters are rejected', async () => {
    const { server, call } = await boot(makeUser('SUPER_ADMIN', ['audit:read']));
    try {
        assert.equal((await call('?from=2026-12-01&to=2026-11-01')).status, 400);
        assert.equal((await call('?from=not-a-date')).status, 400);
        assert.equal((await call('?actorId=nope')).status, 400);
        assert.equal((await call('?limit=1000')).status, 400);
        assert.equal((await call('?page=0')).status, 400);
        assert.equal((await call('/not-a-uuid')).status, 400);
    } finally { await server.close(); }
});

test('audit: one entry shows before/after with sensitive keys redacted', async () => {
    const row = entry(2, {
        before: { role: 'NURSE', passwordHash: 'abc', nested: { refreshToken: 'x', ok: 1 } },
        after: { role: 'DOCTOR', list: [{ secret: 's', fine: true }] }
    });
    const { server, call } = await boot(makeUser('SUPER_ADMIN', ['audit:read']), [row]);
    try {
        const res = await call(`/${UID(2)}`);
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.equal(body.data.before.role, 'NURSE');
        assert.equal(body.data.before.passwordHash, '[redacted]');
        assert.equal(body.data.before.nested.refreshToken, '[redacted]');
        assert.equal(body.data.before.nested.ok, 1);
        assert.equal(body.data.after.list[0].secret, '[redacted]');
        assert.equal(body.data.after.list[0].fine, true);
        assert.equal((await call(`/${UID(9)}`)).status, 404);
    } finally { await server.close(); }
});

test('audit: filters endpoint lists actions and entity types', async () => {
    const { server, call } = await boot(makeUser('SUPER_ADMIN', ['audit:read']));
    try {
        const body = await (await call('/filters')).json();
        assert.deepEqual(body.data.actions, ['LOGIN', 'LOGIN_FAILED']);
        assert.deepEqual(body.data.entityTypes, ['UserAccount']);
    } finally { await server.close(); }
});

test('audit: CSV export neutralises formulas, quotes values and is itself audited', async () => {
    const rows = [entry(2, { summary: '=HYPERLINK("http://x")', actorName: 'Smith, Ann' })];
    const { server, call, written } = await boot(makeUser('SUPER_ADMIN', ['audit:read']), rows);
    try {
        const res = await call('/export?action=LOGIN');
        const bytes = new Uint8Array(await res.arrayBuffer());
        // UTF-8 byte-order mark so Excel reads accented names correctly (res.text() would strip it)
        assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
        const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/csv/);
        assert.match(res.headers.get('content-disposition'), /attachment/);
        assert.match(text, /^﻿When \(UTC\),Actor/);
        assert.ok(text.includes('"\'=HYPERLINK(""http://x"")"'), text);
        assert.ok(text.includes('"Smith, Ann"'));
        assert.equal(written.length, 1);
        assert.equal(written[0].action, 'AUDIT_EXPORT');
        assert.equal(written[0].after.count, 1);
    } finally { await server.close(); }
});

test('audit: export is capped', async () => {
    const service = freshRequire('../src/modules/audit/audit.service');
    const many = Array.from({ length: service.EXPORT_LIMIT + 1 }, (_, i) => entry(2, { id: `id-${i}` }));
    installFakePrisma({ auditLog: { findMany: async args => many.slice(0, args.take) } });
    const fresh = freshRequire('../src/modules/audit/audit.service');
    const result = await fresh.exportCsv({});
    assert.equal(result.count, fresh.EXPORT_LIMIT);
    assert.equal(result.truncated, true);
});

test('audit: the module is read-only (no write routes)', async () => {
    const { server } = await boot(makeUser('SUPER_ADMIN', ['audit:read']), [entry(2)]);
    try {
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            const res = await fetch(`${server.base}/api/audit/${UID(2)}`, { method, headers: { Authorization: 'Bearer x' } });
            assert.notEqual(res.status, 200, method);
            assert.notEqual(res.status, 204, method);
        }
    } finally { await server.close(); }
});

test('audit: permission matrix gives audit:read only to the two administrator roles', () => {
    const matrix = require('../prisma/permissions.matrix.json').matrix;
    const holders = Object.entries(matrix).filter(([, perms]) => Object.keys(perms).includes('audit:read')).map(([role]) => role).sort();
    assert.deepEqual(holders, ['HOSPITAL_ADMIN', 'SUPER_ADMIN']);
});

test('audit: csvCell and redact helpers', () => {
    const { csvCell, redact } = freshRequire('../src/modules/audit/audit.service');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('+1'), "'+1");
    assert.equal(csvCell('a"b'), '"a""b"');
    assert.equal(csvCell(new Date('2026-01-01T00:00:00Z')), '2026-01-01T00:00:00.000Z');
    assert.deepEqual(redact({ authorization: 'Bearer z', cookie: 'c', n: 1 }), { authorization: '[redacted]', cookie: '[redacted]', n: 1 });
});
