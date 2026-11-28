const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const PASSWORD = 'Correct-Horse-Battery-1';

function makeDb() {
    const db = {
        users: new Map(),
        tokens: [],
        audits: []
    };

    const user = {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'doc@example.com',
        displayName: 'Dr Test',
        passwordHash: bcrypt.hashSync(PASSWORD, 4),
        isActive: true,
        failedLoginCount: 0,
        lockedUntil: null,
        tokenVersion: 0,
        mustChangePassword: false,
        employeeId: null,
        employee: null,
        role: {
            key: 'RECEPTIONIST',
            permissions: [{ scope: 'ALL', permission: { key: 'patients:read' } }]
        }
    };
    db.users.set(user.email, user);
    db.user = user;

    const prisma = {
        userAccount: {
            findUnique: async ({ where }) =>
                where.email ? db.users.get(where.email) || null
                    : [...db.users.values()].find(u => u.id === where.id) || null,
            update: async ({ where, data }) => {
                const u = [...db.users.values()].find(x => x.id === where.id);
                for (const [k, v] of Object.entries(data)) {
                    if (v && typeof v === 'object' && 'increment' in v) u[k] += v.increment;
                    else u[k] = v;
                }
                return { ...u };
            }
        },
        refreshToken: {
            create: async ({ data }) => {
                const row = { id: `t${db.tokens.length + 1}`, revokedAt: null, ...data };
                db.tokens.push(row);
                return row;
            },
            findUnique: async ({ where }) => {
                const row = db.tokens.find(t => t.tokenHash === where.tokenHash);
                return row ? { ...row, user: db.user } : null;
            },
            updateMany: async ({ where, data }) => {
                let count = 0;
                for (const t of db.tokens) {
                    const match =
                        (where.id === undefined || t.id === where.id) &&
                        (where.userId === undefined || t.userId === where.userId) &&
                        (where.tokenHash === undefined || t.tokenHash === where.tokenHash) &&
                        (where.revokedAt !== null || t.revokedAt === null);
                    if (match) { Object.assign(t, data); count++; }
                }
                return { count };
            }
        },
        auditLog: {
            create: async ({ data }) => { db.audits.push(data); }
        },
        $transaction: async fn => fn(prisma)
    };

    return { db, prisma };
}

async function setup() {
    const { db, prisma } = makeDb();
    installFakePrisma(prisma);
    const app = freshRequire('../src/app');
    const server = await startApp(app);
    return { db, server };
}

async function login(server, email, password) {
    const response = await fetch(`${server.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
    });
    return { response, body: await response.json() };
}

test('unknown email and wrong password give the same response', async () => {
    const { db, server } = await setup();
    try {
        const unknown = await login(server, 'nobody@example.com', 'whatever-password');
        const wrong = await login(server, db.user.email, 'wrong-password-123');
        assert.equal(unknown.response.status, 401);
        assert.equal(wrong.response.status, 401);
        assert.equal(unknown.body.message, wrong.body.message);
    } finally { await server.close(); }
});

test('five wrong passwords lock the account; lock reveals itself only with the right password', async () => {
    const { db, server } = await setup();
    try {
        for (let i = 0; i < 5; i++) await login(server, db.user.email, 'wrong-password-123');
        assert.ok(db.user.lockedUntil > new Date());

        const wrongWhileLocked = await login(server, db.user.email, 'wrong-password-123');
        assert.equal(wrongWhileLocked.response.status, 401);
        assert.equal(db.user.failedLoginCount, 5, 'no extra count while locked');

        const rightWhileLocked = await login(server, db.user.email, PASSWORD);
        assert.equal(rightWhileLocked.response.status, 423);
        assert.ok(db.audits.some(a => a.action === 'ACCOUNT_LOCKED'));
    } finally { await server.close(); }
});

test('expired lock starts a fresh failed-attempt count', async () => {
    const { db, server } = await setup();
    try {
        db.user.failedLoginCount = 5;
        db.user.lockedUntil = new Date(Date.now() - 1000);
        await login(server, db.user.email, 'wrong-password-123');
        assert.equal(db.user.failedLoginCount, 1);
        assert.equal(db.user.lockedUntil, null);
    } finally { await server.close(); }
});

test('successful login returns token, permissions and a httpOnly cookie', async () => {
    const { db, server } = await setup();
    try {
        const { response, body } = await login(server, db.user.email, PASSWORD);
        assert.equal(response.status, 200);
        assert.ok(body.accessToken);
        assert.deepEqual(body.user.permissions, [{ key: 'patients:read', scope: 'ALL' }]);
        assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
        assert.ok(db.audits.some(a => a.action === 'LOGIN'));
    } finally { await server.close(); }
});

test('inactive account cannot log in and gets the generic error', async () => {
    const { db, server } = await setup();
    try {
        db.user.isActive = false;
        const { response, body } = await login(server, db.user.email, PASSWORD);
        assert.equal(response.status, 401);
        assert.match(body.message, /Invalid login credentials/);
    } finally { await server.close(); }
});

test('refresh rotates the token; reusing an old one ends all sessions', async () => {
    const { db, server } = await setup();
    try {
        const first = await login(server, db.user.email, PASSWORD);
        const cookie1 = first.response.headers.get('set-cookie').split(';')[0];

        const refreshed = await fetch(`${server.base}/api/auth/refresh`, {
            method: 'POST', headers: { Cookie: cookie1 }
        });
        assert.equal(refreshed.status, 200);
        const cookie2 = refreshed.headers.get('set-cookie').split(';')[0];
        assert.notEqual(cookie1, cookie2);

        // Make the first token look older than the grace window, then replay it.
        db.tokens[0].revokedAt = new Date(Date.now() - 60 * 1000);
        const replay = await fetch(`${server.base}/api/auth/refresh`, {
            method: 'POST', headers: { Cookie: cookie1 }
        });
        assert.equal(replay.status, 401);
        assert.ok(db.tokens.every(t => t.revokedAt), 'all sessions revoked');
        assert.ok(db.audits.some(a => a.action === 'REFRESH_TOKEN_REUSE'));
    } finally { await server.close(); }
});

test('refresh rejects untrusted browser origins', async () => {
    const { server } = await setup();
    try {
        const response = await fetch(`${server.base}/api/auth/refresh`, {
            method: 'POST', headers: { Origin: 'https://evil.example' }
        });
        assert.equal(response.status, 403);
    } finally { await server.close(); }
});

test('refresh and logout accept the own address of the app (public tunnel) but still refuse other sites', async () => {
    const { server } = await setup();
    const hostOfServer = server.base.replace('http://', '');
    const call = (headers) => fetch(`${server.base}/api/auth/refresh`, { method: 'POST', headers });
    try {
        // Origin equal to the host the request was sent to: same-origin, not blocked (401 = no cookie, not 403)
        assert.equal((await call({ Origin: server.base })).status, 401);
        // A tunnel that reports its public host through X-Forwarded-Host
        assert.equal((await call({ Origin: 'https://demo-5173.devtunnels.example', 'X-Forwarded-Host': 'demo-5173.devtunnels.example' })).status, 401);
        // Another site is refused, even if it claims a host that is not ours
        assert.equal((await call({ Origin: 'https://evil.example' })).status, 403);
        assert.equal((await call({ Origin: 'https://evil.example', 'X-Forwarded-Host': hostOfServer })).status, 403);
        assert.equal((await call({ Origin: 'not a url' })).status, 403);
    } finally { await server.close(); }
});

test('password validator enforces the 72-byte bcrypt limit', () => {
    const { changePasswordSchema } = freshRequire('../src/validators/auth.validator');
    const tooLong = 'é'.repeat(40); // 80 bytes, 40 characters
    const result = changePasswordSchema.safeParse({
        currentPassword: 'old-password-123',
        newPassword: tooLong,
        confirmPassword: tooLong
    });
    assert.equal(result.success, false);
});
