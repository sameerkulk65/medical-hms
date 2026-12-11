// Registration, forgot password and reset password. These run against a stateful
// in-memory database and a stand-in for the mail transport, so they check the
// application's rules (not real PostgreSQL, and no real email is sent).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const PUBLIC_ENV = { PUBLIC_REGISTRATION: undefined, COOKIE_SAMESITE: undefined, COOKIE_SECURE: undefined };
const MAIL_ENV = { SMTP_HOST: 'smtp.example.test', MAIL_FROM: 'Medicare <no-reply@example.test>', APP_PUBLIC_URL: 'https://hms.example.test', SMTP_USER: 'u', SMTP_PASS: 'p' };
const NO_MAIL_ENV = { SMTP_HOST: undefined, MAIL_FROM: undefined, APP_PUBLIC_URL: undefined, SMTP_USER: undefined, SMTP_PASS: undefined };

function withEnv(vars) {
    const saved = {};

    for (const [key, value] of Object.entries(vars)) {
        saved[key] = process.env[key];

        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }

    return () => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } };
}

let counter = 0;
const newId = () => `${String(++counter).padStart(8, '0')}-0000-4000-8000-000000000000`;

// Stand-in for nodemailer, installed before the mailer module loads.
const sent = [];
const nodemailerPath = require.resolve('nodemailer');

require.cache[nodemailerPath] = {
    id: nodemailerPath, filename: nodemailerPath, loaded: true, children: [], paths: [],
    exports: { createTransport: () => ({ sendMail: async message => { sent.push(message); } }) }
};

function makeWorld(initialUsers = []) {
    const world = { users: [], roles: [], rolePerms: [], tokens: [], refresh: [], audits: [] };

    const withRole = user => {
        if (!user) return null;

        const role = world.roles.find(item => item.id === user.roleId) || { key: 'X', permissions: [] };

        return {
            ...user,
            employee: null,
            employeeId: null,
            role: { ...role, permissions: world.rolePerms.filter(item => item.roleId === user.roleId).map(item => ({ scope: item.scope, permission: { key: item.key } })) }
        };
    };

    const apply = (target, data) => {
        for (const [key, value] of Object.entries(data)) {
            target[key] = value && typeof value === 'object' && 'increment' in value ? (target[key] || 0) + value.increment : value;
        }
    };

    const fake = {
        $transaction: async arg => (Array.isArray(arg) ? Promise.all(arg) : arg(fake)),
        auditLog: { create: async ({ data }) => { world.audits.push(data); } },
        role: {
            upsert: async ({ where, create }) => {
                let role = world.roles.find(item => item.key === where.key);

                if (!role) { role = { id: newId(), ...create }; world.roles.push(role); }

                return role;
            }
        },
        rolePermission: { count: async ({ where }) => world.rolePerms.filter(item => item.roleId === where.roleId).length },
        userAccount: {
            findUnique: async ({ where }) => withRole(where.email ? world.users.find(user => user.email === where.email) : world.users.find(user => user.id === where.id)),
            create: async ({ data }) => {
                if (world.users.some(user => user.email === data.email)) { const error = new Error('Unique'); error.code = 'P2002'; throw error; }

                const user = { id: newId(), failedLoginCount: 0, lockedUntil: null, tokenVersion: 0, ...data };

                world.users.push(user);

                return user;
            },
            update: async ({ where, data }) => { const user = world.users.find(item => item.id === where.id); apply(user, data); return user; }
        },
        passwordResetToken: {
            updateMany: async ({ where, data }) => {
                let count = 0;

                for (const token of world.tokens) {
                    const match = (!where.id || token.id === where.id) && (!where.userId || token.userId === where.userId)
                        && (where.usedAt !== null || token.usedAt === null) && (!where.expiresAt || token.expiresAt > where.expiresAt.gt);

                    if (match) { Object.assign(token, data); count += 1; }
                }

                return { count };
            },
            create: async ({ data }) => { const token = { id: newId(), usedAt: null, createdAt: new Date(), ...data }; world.tokens.push(token); return token; },
            findUnique: async ({ where }) => {
                const token = world.tokens.find(item => item.tokenHash === where.tokenHash);

                return token ? { ...token, user: withRole(world.users.find(user => user.id === token.userId)) } : null;
            }
        },
        refreshToken: {
            create: async ({ data }) => { world.refresh.push({ id: newId(), revokedAt: null, ...data }); },
            updateMany: async ({ where, data }) => {
                let count = 0;

                for (const token of world.refresh) {
                    if (token.userId === where.userId && token.revokedAt === null) { Object.assign(token, data); count += 1; }
                }

                return { count };
            }
        }
    };

    for (const spec of initialUsers) {
        let role = world.roles.find(item => item.key === spec.role);

        if (!role) { role = { id: newId(), key: spec.role, name: spec.role }; world.roles.push(role); }

        for (const key of spec.permissions || []) world.rolePerms.push({ roleId: role.id, key, scope: 'ALL' });

        world.users.push({
            id: newId(), email: spec.email, displayName: spec.name || 'Existing User', roleId: role.id, isActive: spec.isActive !== false,
            passwordHash: bcrypt.hashSync(spec.password || 'correct-password-1', 4), mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, tokenVersion: 0
        });
    }

    installFakePrisma(fake);

    return world;
}

async function boot(world) {
    const server = await startApp(freshRequire('../src/app'));
    const post = (path, body, headers = {}) => fetch(`${server.base}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    return { server, post, world };
}

const waitFor = async (predicate, ms = 1500) => {
    const end = Date.now() + ms;

    while (Date.now() < end) { if (predicate()) return true; await new Promise(resolve => setTimeout(resolve, 15)); }

    return predicate();
};

const tokenFromMail = message => (message.text.match(/token=([A-Za-z0-9_-]+)/) || [])[1];
const GOOD = { fullName: 'Asha Rao', email: 'Asha.Rao@Gmail.com', password: 'a-long-password-1', confirmPassword: 'a-long-password-1' };

// ---- Registration -------------------------------------------------------------------------

test('registration: creates a restricted account with a hashed password and a normalised email', async () => {
    const restore = withEnv({ ...PUBLIC_ENV, ...NO_MAIL_ENV });
    const world = makeWorld();
    const { server, post } = await boot(world);

    try {
        const res = await post('/auth/register', GOOD);
        const body = await res.json();

        assert.equal(res.status, 201);
        assert.match(body.message, /no hospital access/i);

        const user = world.users[0];

        assert.equal(user.email, 'asha.rao@gmail.com');
        assert.equal(user.displayName, 'Asha Rao');
        assert.equal(world.roles.find(role => role.id === user.roleId).key, 'PATIENT');
        assert.equal(world.rolePerms.length, 0, 'the public role holds no permissions');
        assert.notEqual(user.passwordHash, GOOD.password);
        assert.match(user.passwordHash, /^\$2[aby]\$/);
        assert.ok(await bcrypt.compare(GOOD.password, user.passwordHash));
        assert.ok(world.audits.some(entry => entry.action === 'USER_REGISTERED'));
        assert.ok(!JSON.stringify(world.audits).includes(GOOD.password), 'no password in the audit log');
    } finally { await server.close(); restore(); }
});

test('registration: duplicates (any letter case) and invalid data are refused without creating anything', async () => {
    const restore = withEnv({ ...PUBLIC_ENV, ...NO_MAIL_ENV });
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@gmail.com' }]);
    const { server, post } = await boot(world);

    try {
        assert.equal((await post('/auth/register', { ...GOOD, email: 'DOC@Gmail.com' })).status, 409);
        assert.equal((await post('/auth/register', GOOD)).status, 201);
        const again = await post('/auth/register', GOOD);

        assert.equal(again.status, 409);
        assert.equal((await again.json()).code, 'EMAIL_EXISTS');

        const bad = [
            { ...GOOD, email: 'new1@gmail.com', password: 'short', confirmPassword: 'short' },
            { ...GOOD, email: 'new2@gmail.com', confirmPassword: 'different-password-9' },
            { ...GOOD, email: 'not-an-email' },
            { ...GOOD, email: 'new3@gmail.com', fullName: '<script>alert(1)</script>' },
            { ...GOOD, email: 'new4@gmail.com', fullName: '' },
            { ...GOOD, email: 'new5@gmail.com', password: 'x'.repeat(80), confirmPassword: 'x'.repeat(80) }
        ];

        for (const body of bad) assert.equal((await post('/auth/register', body)).status, 400, JSON.stringify(body).slice(0, 60));

        assert.equal(world.users.length, 2, 'only the existing doctor and the one valid registration');
    } finally { await server.close(); restore(); }
});

test('registration: enforces letters-only fullName and @gmail.com email domain', async () => {
    const restore = withEnv({ ...PUBLIC_ENV, ...NO_MAIL_ENV });
    const world = makeWorld();
    const { server, post } = await boot(world);

    try {
        for (const bad of [
            { ...GOOD, email: 'shrikar@shrikar.me' },
            { ...GOOD, email: 'shrikar@shrikar.com' },
            { ...GOOD, email: 'shrikar@example.com' },
            { ...GOOD, email: 'asha@gmail.com', fullName: 'Asha123' },
            { ...GOOD, email: 'asha2@gmail.com', fullName: 'Asha_Rao' }
        ]) {
            assert.equal((await post('/auth/register', bad)).status, 400, JSON.stringify(bad));
        }

        assert.equal(world.users.length, 0);
    } finally { await server.close(); restore(); }
});

test('registration: a caller cannot choose a privileged role, and a role with permissions blocks registration', async () => {
    const restore = withEnv({ ...PUBLIC_ENV, ...NO_MAIL_ENV });
    let world = makeWorld();
    let ctx = await boot(world);

    try {
        const res = await ctx.post('/auth/register', { ...GOOD, role: 'SUPER_ADMIN', roleKey: 'SUPER_ADMIN', roleId: 'anything', isActive: true, permissions: ['patients:read'], employeeId: newId() });

        assert.equal(res.status, 201);
        assert.equal(world.roles.find(role => role.id === world.users[0].roleId).key, 'PATIENT', 'extra fields are ignored');
        assert.equal(world.users[0].employeeId, undefined);
    } finally { await ctx.server.close(); }

    // If an administrator has given the public role permissions, registration stops.
    world = makeWorld();
    world.roles.push({ id: 'role-patient', key: 'PATIENT', name: 'Patient' });
    world.rolePerms.push({ roleId: 'role-patient', key: 'patients:read', scope: 'ALL' });
    ctx = await boot(world);

    try {
        const res = await ctx.post('/auth/register', GOOD);

        assert.equal(res.status, 503);
        assert.equal(world.users.length, 0);
    } finally { await ctx.server.close(); restore(); }
});

test('registration can be switched off, and the options endpoint says what is available', async () => {
    let restore = withEnv({ ...NO_MAIL_ENV, PUBLIC_REGISTRATION: 'off' });
    let ctx = await boot(makeWorld());

    try {
        assert.equal((await ctx.post('/auth/register', GOOD)).status, 403);
        const options = await (await fetch(`${ctx.server.base}/api/auth/options`)).json();

        assert.deepEqual([options.registrationEnabled, options.passwordResetEnabled], [false, false]);
    } finally { await ctx.server.close(); restore(); }

    restore = withEnv({ ...MAIL_ENV, PUBLIC_REGISTRATION: undefined });
    ctx = await boot(makeWorld());

    try {
        const options = await (await fetch(`${ctx.server.base}/api/auth/options`)).json();

        assert.deepEqual([options.registrationEnabled, options.passwordResetEnabled], [true, true]);
    } finally { await ctx.server.close(); restore(); }
});

test('a self-registered user can sign in but has no access to hospital data', async () => {
    const restore = withEnv({ ...PUBLIC_ENV, ...NO_MAIL_ENV });
    const world = makeWorld();
    const { server, post } = await boot(world);

    try {
        await post('/auth/register', GOOD);

        const login = await post('/auth/login', { email: 'asha.rao@gmail.com', password: GOOD.password });
        const session = await login.json();

        assert.equal(login.status, 200);
        assert.equal(session.user.role, 'PATIENT');
        assert.deepEqual(session.user.permissions, []);

        const headers = { Authorization: `Bearer ${session.accessToken}` };
        const dashboard = await (await fetch(`${server.base}/api/dashboard`, { headers })).json();

        assert.equal(dashboard.data.restricted, true);
        assert.equal(dashboard.data.totalPatients, 0);

        for (const path of ['/patients', '/appointments', '/pharmacy/medicines', '/billing/invoices', '/insurance/claims', '/admissions', '/lab/orders', '/documents/patient/' + newId()]) {
            const res = await fetch(`${server.base}/api${path}`, { headers });

            assert.equal(res.status, 403, `${path} must be refused (got ${res.status})`);
        }
    } finally { await server.close(); restore(); }
});

// ---- Forgot password ------------------------------------------------------------------------------

test('forgot password: says plainly when email is not configured, instead of pretending', async () => {
    const restore = withEnv(NO_MAIL_ENV);
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com' }]);
    const { server, post } = await boot(world);

    try {
        sent.length = 0;
        const res = await post('/auth/forgot-password', { email: 'doc@example.com' });
        const body = await res.json();

        assert.equal(res.status, 503);
        assert.equal(body.code, 'EMAIL_NOT_CONFIGURED');
        assert.match(body.message, /not set up/i);
        assert.equal(world.tokens.length, 0);
        assert.equal(sent.length, 0);
    } finally { await server.close(); restore(); }
});

test('forgot password: same answer for known and unknown addresses; only a hash is stored; link goes by email', async () => {
    const restore = withEnv(MAIL_ENV);
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com', name: 'Dr. Meera' }, { role: 'NURSE', email: 'off@example.com', isActive: false }]);
    const { server, post } = await boot(world);

    try {
        sent.length = 0;

        const known = await post('/auth/forgot-password', { email: 'DOC@example.com' });
        const unknown = await post('/auth/forgot-password', { email: 'nobody@example.com' });
        const inactive = await post('/auth/forgot-password', { email: 'off@example.com' });

        assert.equal(known.status, 200);
        assert.deepEqual(await unknown.json(), await known.json(), 'identical response either way');
        assert.equal(inactive.status, 200);

        assert.ok(await waitFor(() => sent.length >= 1), 'an email is sent for the real account');
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(sent.length, 1, 'none for the unknown or inactive address');
        assert.equal(sent[0].to, 'doc@example.com');

        const token = tokenFromMail(sent[0]);

        assert.ok(token && token.length >= 40, 'a long random token is in the link');
        assert.match(sent[0].text, /https:\/\/hms\.example\.test\/#\/reset-password\?token=/);
        assert.ok(!/password:/i.test(sent[0].text.replace(/reset|choose|your password|new password/gi, '')), 'the email never contains a password');

        assert.equal(world.tokens.length, 1);
        assert.notEqual(world.tokens[0].tokenHash, token);
        assert.equal(world.tokens[0].tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
        assert.ok(!JSON.stringify(world).includes(token), 'the raw token is not stored anywhere');
        assert.ok(world.tokens[0].expiresAt > new Date() && world.tokens[0].expiresAt < new Date(Date.now() + 31 * 60000), 'expires within 30 minutes');
        assert.ok(!JSON.stringify(world.audits).includes(token), 'the token is not in the audit log');
    } finally { await server.close(); restore(); }
});

test('forgot password: at most 3 emails per address per hour, and a new request replaces the old link', async () => {
    const restore = withEnv(MAIL_ENV);
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com' }]);
    const { server, post } = await boot(world);

    try {
        sent.length = 0;

        for (let attempt = 0; attempt < 5; attempt += 1) {
            assert.equal((await post('/auth/forgot-password', { email: 'doc@example.com' })).status, 200);
            await new Promise(resolve => setTimeout(resolve, 60));
        }

        await waitFor(() => sent.length >= 3);
        await new Promise(resolve => setTimeout(resolve, 150));
        assert.equal(sent.length, 3, 'the fourth and fifth requests send nothing');

        const first = tokenFromMail(sent[0]);
        const last = tokenFromMail(sent[2]);
        const verify = token => post('/auth/reset-password/verify', { token });

        assert.equal((await verify(first)).status, 400, 'an older link stops working once a newer one exists');
        assert.equal((await verify(last)).status, 200);
    } finally { await server.close(); restore(); }
});

// ---- Verify and reset ---------------------------------------------------------------------------------------

async function requestLink(world, post, email = 'doc@example.com') {
    sent.length = 0;
    await post('/auth/forgot-password', { email });
    await waitFor(() => sent.length >= 1);

    return tokenFromMail(sent[0]);
}

test('reset password: a valid link sets the new password, ends every session, and works only once', async () => {
    const restore = withEnv(MAIL_ENV);
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com', password: 'old-password-123' }]);
    const { server, post } = await boot(world);

    try {
        world.users[0].failedLoginCount = 4;
        world.users[0].lockedUntil = new Date(Date.now() + 600000);
        world.refresh.push({ id: newId(), userId: world.users[0].id, revokedAt: null }, { id: newId(), userId: world.users[0].id, revokedAt: null });

        const token = await requestLink(world, post);
        const verify = await post('/auth/reset-password/verify', { token });
        const verifyBody = await verify.json();

        assert.equal(verify.status, 200);
        assert.equal(verifyBody.valid, true);
        assert.ok(!JSON.stringify(verifyBody).includes('doc@example.com'), 'verifying reveals nothing about the account');

        const reset = await post('/auth/reset-password', { token, newPassword: 'brand-new-password-7', confirmPassword: 'brand-new-password-7' });

        assert.equal(reset.status, 200);

        const user = world.users[0];

        assert.ok(await bcrypt.compare('brand-new-password-7', user.passwordHash));
        assert.notEqual(user.passwordHash, 'brand-new-password-7');
        assert.equal(user.tokenVersion, 1, 'access tokens issued before are now invalid');
        assert.equal(user.failedLoginCount, 0);
        assert.equal(user.lockedUntil, null);
        assert.ok(world.refresh.every(item => item.revokedAt), 'all refresh sessions revoked');
        assert.ok(world.tokens.every(item => item.usedAt), 'the link is marked used');
        assert.ok(world.audits.some(entry => entry.action === 'PASSWORD_RESET_COMPLETED'));

        // The same link cannot be used again.
        assert.equal((await post('/auth/reset-password', { token, newPassword: 'another-password-88', confirmPassword: 'another-password-88' })).status, 400);
        assert.equal((await post('/auth/reset-password/verify', { token })).status, 400);

        // Old password is dead, new one signs in.
        assert.equal((await post('/auth/login', { email: 'doc@example.com', password: 'old-password-123' })).status, 401);
        assert.equal((await post('/auth/login', { email: 'doc@example.com', password: 'brand-new-password-7' })).status, 200);
    } finally { await server.close(); restore(); }
});

test('reset password: expired, unknown, malformed and invalid requests are refused', async () => {
    const restore = withEnv(MAIL_ENV);
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com', password: 'old-password-123' }]);
    const { server, post } = await boot(world);

    try {
        const token = await requestLink(world, post);
        const before = world.users[0].passwordHash;
        const body = { token, newPassword: 'brand-new-password-7', confirmPassword: 'brand-new-password-7' };

        assert.equal((await post('/auth/reset-password', { ...body, confirmPassword: 'mismatch-password-1' })).status, 400, 'mismatch');
        assert.equal((await post('/auth/reset-password', { ...body, newPassword: 'short', confirmPassword: 'short' })).status, 400, 'too short');
        assert.equal((await post('/auth/reset-password', { ...body, newPassword: 'old-password-123', confirmPassword: 'old-password-123' })).status, 400, 'same as current');
        assert.equal((await post('/auth/reset-password', { ...body, token: 'A'.repeat(43) })).status, 400, 'unknown token');
        assert.equal((await post('/auth/reset-password', { ...body, token: 'bad token!' })).status, 400, 'malformed token');
        assert.equal(world.users[0].passwordHash, before, 'nothing changed so far');

        world.tokens[0].expiresAt = new Date(Date.now() - 1000);
        assert.equal((await post('/auth/reset-password', body)).status, 400, 'expired');
        assert.equal((await post('/auth/reset-password/verify', { token })).status, 400, 'expired link fails verification');
        assert.equal(world.users[0].passwordHash, before);
    } finally { await server.close(); restore(); }
});

// ---- Sign-in diagnostics and cookies ------------------------------------------------------------------------

test('sign-in failures leave a diagnosable record without storing the email or password', async () => {
    const restore = withEnv(NO_MAIL_ENV);
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com', password: 'right-password-1' }, { role: 'NURSE', email: 'off@example.com', isActive: false, password: 'right-password-1' }]);
    const { server, post } = await boot(world);
    const phone = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel) Chrome/120 Mobile' };

    try {
        assert.equal((await post('/auth/login', { email: 'ghost@example.com', password: 'whatever-123456' }, phone)).status, 401);
        assert.equal((await post('/auth/login', { email: 'doc@example.com', password: 'wrong-password-1' }, phone)).status, 401);
        assert.equal((await post('/auth/login', { email: 'off@example.com', password: 'right-password-1' }, phone)).status, 401, 'inactive account');

        const unknown = world.audits.find(entry => entry.action === 'LOGIN_FAILED_UNKNOWN');
        const wrong = world.audits.find(entry => entry.action === 'LOGIN_FAILED');

        assert.ok(unknown && /Android/.test(unknown.summary), 'unknown address recorded with the device');
        assert.ok(wrong && /Android/.test(wrong.summary));
        assert.ok(world.audits.some(entry => entry.action === 'LOGIN_DENIED'), 'inactive account is recorded');

        const text = JSON.stringify(world.audits);

        assert.ok(!text.includes('ghost@example.com') && !text.includes('wrong-password-1') && !text.includes('right-password-1'));

        // Five wrong passwords still lock the account.
        for (let i = 0; i < 5; i += 1) await post('/auth/login', { email: 'doc@example.com', password: 'wrong-password-1' });

        const locked = await post('/auth/login', { email: 'doc@example.com', password: 'right-password-1' });

        assert.equal(locked.status, 423);
    } finally { await server.close(); restore(); }
});

test('refresh cookie attributes follow the deployment settings', async () => {
    const world = makeWorld([{ role: 'DOCTOR', email: 'doc@example.com', password: 'right-password-1' }]);

    for (const [env, expect] of [
        [{ COOKIE_SAMESITE: undefined, COOKIE_SECURE: undefined, NODE_ENV: 'test' }, [/SameSite=Lax/i, /HttpOnly/i, /Path=\/api\/auth/i]],
        [{ COOKIE_SAMESITE: 'none', COOKIE_SECURE: undefined, NODE_ENV: 'test' }, [/SameSite=None/i, /Secure/i, /HttpOnly/i]],
        [{ COOKIE_SAMESITE: undefined, COOKIE_SECURE: 'true', NODE_ENV: 'test' }, [/SameSite=Lax/i, /Secure/i]]
    ]) {
        const restore = withEnv({ ...NO_MAIL_ENV, ...env });
        const { server, post } = await boot(world);

        try {
            const res = await post('/auth/login', { email: 'doc@example.com', password: 'right-password-1' });
            const cookie = res.headers.get('set-cookie') || '';

            assert.equal(res.status, 200);
            for (const pattern of expect) assert.match(cookie, pattern);
        } finally { await server.close(); restore(); }
    }
});

test('health reports configuration without secrets, and can test the database', async () => {
    const restore = withEnv({ ...MAIL_ENV, DATABASE_URL: 'file:C:/SecretFolder/hospital-data.db', CORS_ORIGINS: 'https://hms.example.test' });
    installFakePrisma({ $queryRaw: async () => [{ ok: 1 }] });
    const server = await startApp(freshRequire('../src/app'));

    try {
        const plain = await (await fetch(`${server.base}/api/health`)).json();
        const deep = await (await fetch(`${server.base}/api/health?deep=1`)).json();
        const text = JSON.stringify(plain);

        assert.equal(plain.config.corsConfigured, true);
        assert.equal(plain.config.passwordResetEmailConfigured, true);
        assert.match(plain.config.databaseTag, /^[0-9a-f]{8}$/);
        assert.ok(!text.includes('SecretFolder') && !text.includes('hospital-data'), 'no file path in the response');
        assert.equal(deep.database.reachable, true);
    } finally { await server.close(); restore(); }
});
