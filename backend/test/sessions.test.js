const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const PASSWORD = 'Correct-Horse-Battery-1';
const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const EDGE_ANDROID = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36 EdgA/126.0';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

function makeUser(id, email) {
    return {
        id, email, displayName: email, passwordHash: bcrypt.hashSync(PASSWORD, 4), isActive: true,
        failedLoginCount: 0, lockedUntil: null, tokenVersion: 0, mustChangePassword: false, employeeId: null, employee: null,
        role: { key: 'RECEPTIONIST', permissions: [{ scope: 'ALL', permission: { key: 'patients:read' } }] }
    };
}

// Small in-memory prisma: users, refresh tokens (with the filters the sessions
// module uses) and the audit log.
function makeDb() {
    const db = { users: [makeUser(ID_A, 'a@example.com'), makeUser(ID_B, 'b@example.com')], tokens: [], audits: [], selects: [] };

    const matches = (t, where = {}) =>
        (where.id === undefined || (typeof where.id === 'object' ? t.id !== where.id.not : t.id === where.id)) &&
        (where.userId === undefined || t.userId === where.userId) &&
        (where.tokenHash === undefined || t.tokenHash === where.tokenHash) &&
        (where.revokedAt === undefined || (where.revokedAt === null ? t.revokedAt === null : true)) &&
        (where.expiresAt === undefined || t.expiresAt > where.expiresAt.gt);

    const prisma = {
        userAccount: {
            findUnique: async ({ where }) => db.users.find(u => (where.email ? u.email === where.email : u.id === where.id)) || null,
            update: async ({ where, data }) => {
                const u = db.users.find(x => x.id === where.id);
                for (const [k, v] of Object.entries(data)) u[k] = v && typeof v === 'object' && 'increment' in v ? u[k] + v.increment : v;
                return { ...u };
            }
        },
        refreshToken: {
            create: async ({ data }) => { const row = { id: `00000000-0000-4000-8000-${String(db.tokens.length + 1).padStart(12, '0')}`, revokedAt: null, createdAt: new Date(), ...data }; db.tokens.push(row); return row; },
            findUnique: async ({ where }) => { const r = db.tokens.find(t => t.tokenHash === where.tokenHash); return r ? { ...r, user: db.users.find(u => u.id === r.userId) } : null; },
            findFirst: async ({ where, select }) => { db.selects.push(select); return db.tokens.find(t => matches(t, where)) || null; },
            findMany: async ({ where, select, take }) => {
                db.selects.push(select);
                return db.tokens.filter(t => matches(t, where)).sort((x, y) => y.createdAt - x.createdAt).slice(0, take);
            },
            updateMany: async ({ where, data }) => {
                let count = 0;
                for (const t of db.tokens) if (matches(t, where)) { Object.assign(t, data); count++; }
                return { count };
            }
        },
        auditLog: { create: async ({ data }) => { db.audits.push(data); } },
        $transaction: async fn => fn(prisma)
    };

    return { db, prisma };
}

async function setup() {
    const { db, prisma } = makeDb();
    installFakePrisma(prisma);

    // One proxy hop is trusted, as on a hosted deployment, so X-Forwarded-For sets req.ip.
    const savedProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = '1';

    const app = freshRequire('../src/app');

    if (savedProxy === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = savedProxy;

    const server = await startApp(app);

    // Signs a user in from a given "device" and returns a client bound to that session.
    async function signIn(email, agent, ip = '203.0.113.77') {
        const res = await fetch(`${server.base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': agent, 'X-Forwarded-For': ip },
            body: JSON.stringify({ email, password: PASSWORD })
        });
        const body = await res.json();
        const cookie = res.headers.get('set-cookie').split(';')[0];

        assert.equal(res.status, 200, JSON.stringify(body));

        return {
            cookie,
            token: body.accessToken,
            call: (method, path, { cookieOn = true } = {}) => fetch(`${server.base}/api/auth/sessions${path}`, {
                method,
                headers: { Authorization: `Bearer ${body.accessToken}`, ...(cookieOn ? { Cookie: cookie } : {}), 'User-Agent': agent }
            })
        };
    }

    return { db, server, signIn };
}

test('sessions: list shows only my open sessions, marks the current one and hides secrets', async () => {
    const { db, server, signIn } = await setup();
    try {
        const laptop = await signIn('a@example.com', CHROME_WIN);
        await signIn('a@example.com', SAFARI_IPHONE);
        await signIn('b@example.com', EDGE_ANDROID); // someone else
        db.tokens.push({ id: '99999999-9999-4999-8999-999999999999', userId: ID_A, tokenHash: 'old', revokedAt: new Date(), expiresAt: new Date(Date.now() + 1e6), createdAt: new Date(), userAgent: 'x', ipAddress: '1.1.1.1' });
        db.tokens.push({ id: '88888888-8888-4888-8888-888888888888', userId: ID_A, tokenHash: 'expired', revokedAt: null, expiresAt: new Date(Date.now() - 1000), createdAt: new Date(), userAgent: 'x', ipAddress: '1.1.1.1' });

        const res = await laptop.call('GET', '');
        const body = await res.json();

        assert.equal(res.status, 200);
        assert.equal(body.data.length, 2, 'only the two open sessions of user A');
        assert.equal(body.currentKnown, true);
        assert.equal(body.data.filter(s => s.current).length, 1);
        const labels = body.data.map(s => s.label).sort();
        assert.deepEqual(labels, ['Chrome on Windows', 'Safari on iPhone/iPad']);
        assert.ok(body.data.every(s => s.ipAddress === '203.0.113.x'), 'IP is approximate');

        const raw = JSON.stringify(body);
        for (const t of db.tokens) assert.ok(!raw.includes(t.tokenHash), 'no token hash in the response');
        assert.ok(!/userAgent|tokenHash|Mozilla/.test(raw), 'no raw user agent or hash fields');
        for (const select of db.selects.filter(Boolean)) assert.equal(select.tokenHash, undefined, 'token hash is never selected');
    } finally { await server.close(); }
});

test('sessions: authentication is required', async () => {
    const { server } = await setup();
    try {
        for (const [method, path] of [['GET', ''], ['POST', '/revoke-others'], ['DELETE', `/${ID_A}`]]) {
            const res = await fetch(`${server.base}/api/auth/sessions${path}`, { method });
            assert.equal(res.status, 401, `${method} ${path}`);
        }
    } finally { await server.close(); }
});

test('sessions: revoking another device ends it, is audited, and its refresh then fails', async () => {
    const { db, server, signIn } = await setup();
    try {
        const laptop = await signIn('a@example.com', CHROME_WIN);
        const phoneSession = await signIn('a@example.com', SAFARI_IPHONE);
        const list = await (await laptop.call('GET', '')).json();
        const phone = list.data.find(s => !s.current);

        const refreshWith = cookie => fetch(`${server.base}/api/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });

        const res = await laptop.call('DELETE', `/${phone.id}`);
        assert.equal(res.status, 200);
        assert.equal(db.tokens.find(t => t.id === phone.id).revokedAt instanceof Date, true);

        const after = await (await laptop.call('GET', '')).json();
        assert.equal(after.data.length, 1);
        assert.equal(after.data[0].current, true);

        // the ended device can no longer renew its session; this one still can
        assert.equal((await refreshWith(phoneSession.cookie)).status, 401);
        assert.equal((await refreshWith(laptop.cookie)).status, 200);

        const audit = db.audits.find(a => a.action === 'SESSION_REVOKED');
        assert.ok(audit);
        assert.equal(audit.entityId, phone.id);
        assert.equal(audit.actorId, ID_A);
        assert.match(audit.summary, /Safari on iPhone/);
        assert.ok(!JSON.stringify(audit).includes('tokenHash'));
    } finally { await server.close(); }
});

test('sessions: the current session cannot be revoked here', async () => {
    const { db, server, signIn } = await setup();
    try {
        const laptop = await signIn('a@example.com', CHROME_WIN);
        const current = (await (await laptop.call('GET', '')).json()).data[0];
        const res = await laptop.call('DELETE', `/${current.id}`);
        assert.equal(res.status, 400);
        assert.equal(db.tokens.find(t => t.id === current.id).revokedAt, null);
    } finally { await server.close(); }
});

test('sessions: another user\'s session cannot be revoked (404) and stays open', async () => {
    const { db, server, signIn } = await setup();
    try {
        const mine = await signIn('a@example.com', CHROME_WIN);
        await signIn('b@example.com', EDGE_ANDROID);
        const theirs = db.tokens.find(t => t.userId === ID_B);

        const res = await mine.call('DELETE', `/${theirs.id}`);
        assert.equal(res.status, 404);
        assert.equal(theirs.revokedAt, null);
        assert.equal(db.audits.some(a => a.action === 'SESSION_REVOKED'), false);
    } finally { await server.close(); }
});

test('sessions: unknown or malformed ids', async () => {
    const { server, signIn } = await setup();
    try {
        const mine = await signIn('a@example.com', CHROME_WIN);
        assert.equal((await mine.call('DELETE', '/not-a-uuid')).status, 400);
        assert.equal((await mine.call('DELETE', '/77777777-7777-4777-8777-777777777777')).status, 404);
    } finally { await server.close(); }
});

test('sessions: "sign out other devices" keeps this one and other users untouched', async () => {
    const { db, server, signIn } = await setup();
    try {
        const laptop = await signIn('a@example.com', CHROME_WIN);
        await signIn('a@example.com', SAFARI_IPHONE);
        await signIn('a@example.com', EDGE_ANDROID);
        await signIn('b@example.com', EDGE_ANDROID);

        const res = await laptop.call('POST', '/revoke-others');
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.equal(body.count, 2);

        const open = db.tokens.filter(t => t.revokedAt === null);
        assert.equal(open.filter(t => t.userId === ID_A).length, 1, 'only the current session of A remains');
        assert.equal(open.filter(t => t.userId === ID_B).length, 1, 'B is untouched');

        const audit = db.audits.find(a => a.action === 'SESSIONS_REVOKED_OTHERS');
        assert.equal(audit.after.count, 2);

        // nothing left to end: success, no extra audit entry
        const again = await (await laptop.call('POST', '/revoke-others')).json();
        assert.equal(again.count, 0);
        assert.equal(db.audits.filter(a => a.action === 'SESSIONS_REVOKED_OTHERS').length, 1);
    } finally { await server.close(); }
});

test('sessions: without the session cookie "sign out others" refuses instead of ending everything', async () => {
    const { db, server, signIn } = await setup();
    try {
        const laptop = await signIn('a@example.com', CHROME_WIN);
        await signIn('a@example.com', SAFARI_IPHONE);

        const res = await laptop.call('POST', '/revoke-others', { cookieOn: false });
        assert.equal(res.status, 409);
        assert.equal(db.tokens.filter(t => t.userId === ID_A && t.revokedAt === null).length, 2);

        const list = await (await laptop.call('GET', '', { cookieOn: false })).json();
        assert.equal(list.currentKnown, false);
        assert.equal(list.data.some(s => s.current), false);
    } finally { await server.close(); }
});

test('sessions: untrusted browser origins are refused for changes', async () => {
    const { server, signIn, db } = await setup();
    try {
        const laptop = await signIn('a@example.com', CHROME_WIN);
        await signIn('a@example.com', SAFARI_IPHONE);
        const res = await fetch(`${server.base}/api/auth/sessions/revoke-others`, {
            method: 'POST',
            headers: { Origin: 'https://evil.example', Authorization: `Bearer ${laptop.token}`, Cookie: laptop.cookie }
        });
        assert.equal(res.status, 403);
        assert.equal(db.tokens.filter(t => t.revokedAt === null).length, 2);

        const del = await fetch(`${server.base}/api/auth/sessions/${db.tokens[1].id}`, {
            method: 'DELETE',
            headers: { Origin: 'https://evil.example', Authorization: `Bearer ${laptop.token}`, Cookie: laptop.cookie }
        });
        assert.equal(del.status, 403);
        assert.equal(db.tokens.filter(t => t.revokedAt === null).length, 2);
    } finally { await server.close(); }
});

test('sessions: device and address helpers', () => {
    const { describeAgent, approximateIp, deviceClass } = freshRequire('../src/utils/device');
    assert.equal(describeAgent(CHROME_WIN).label, 'Chrome on Windows');
    assert.equal(describeAgent(EDGE_ANDROID).label, 'Edge on Android');
    assert.equal(describeAgent(SAFARI_IPHONE).label, 'Safari on iPhone/iPad');
    assert.equal(describeAgent('Mozilla/5.0 (Windows NT 10.0) Firefox/120.0').label, 'Firefox on Windows');
    assert.equal(describeAgent('').label, 'Unknown browser on Unknown device');
    assert.equal(approximateIp('203.0.113.77'), '203.0.113.x');
    assert.equal(approximateIp('::ffff:198.51.100.9'), '198.51.100.x');
    assert.equal(approximateIp('2001:db8:abcd:12::1'), '2001:db8:abcd::');
    assert.equal(approximateIp('127.0.0.1'), 'This computer (local)');
    assert.equal(approximateIp('::1'), 'This computer (local)');
    assert.equal(approximateIp(null), null);
    // the existing sign-in diagnostic helper is unchanged
    assert.equal(deviceClass({ get: () => CHROME_WIN }), 'Windows desktop');
});
