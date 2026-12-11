const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

// Unique, valid UUIDs for any n.
const U = n => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

const WRITE_KEYS = ['staff:create', 'staff:update', 'staff:change_status', 'staff:manage_account', 'staff:reassign_duties'];
const ADMIN_PERMS = ['staff:read', 'staff:read_self', ...WRITE_KEYS, 'doctors:read', 'nurses:read'];

const ROLES = Object.fromEntries(
    ['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'ACCOUNTANT', 'HR_MANAGER'].map((key, i) => [key, { id: U(i + 1), key, name: key }])
);

const IDS = { SA: U(1), HA: U(2), HR: U(3), REC: U(4), DOC_USER: U(5), SUP_USER: U(6), HA2: U(7), ORPHAN: U(8) };
const EMP = { DOC: U(11), NURSE: U(12), ADMIN: U(13), DRIVER: U(14), INACTIVE: U(15), SUPPORT: U(16), TAKEN_EMAIL: U(17) };

function account(id, email, roleKey, perms, extra = {}) {
    return {
        id, email, displayName: email, passwordHash: bcrypt.hashSync('Old-Password-12345', 4), isActive: true, tokenVersion: 0,
        mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, lastLoginAt: null, createdAt: new Date('2026-01-01'),
        employeeId: null, employee: null, roleId: ROLES[roleKey].id,
        role: { ...ROLES[roleKey], permissions: perms.map(key => ({ scope: 'ALL', permission: { key } })) },
        ...extra
    };
}

function employee(id, type, email, extra = {}) {
    return { id, employeeCode: `EMP-${id.slice(0, 4)}`, type, firstName: 'Test', lastName: type, email, status: 'ACTIVE', archivedAt: null, ...extra };
}

function makeDb() {
    const db = { selects: [], audits: [], tokens: [], resetTokens: [] };

    db.employees = [
        employee(EMP.DOC, 'DOCTOR', 'Doc@Hospital.test'),
        employee(EMP.NURSE, 'NURSE', 'nurse@hospital.test'),
        employee(EMP.ADMIN, 'ADMINISTRATOR', 'admin2@hospital.test'),
        employee(EMP.DRIVER, 'DRIVER', 'driver@hospital.test'),
        employee(EMP.INACTIVE, 'DOCTOR', 'gone@hospital.test', { status: 'RESIGNED' }),
        employee(EMP.SUPPORT, 'PHARMACIST', 'pharm@hospital.test'),
        employee(EMP.TAKEN_EMAIL, 'NURSE', 'taken@hospital.test')
    ];

    db.users = [
        account(IDS.SA, 'sa@hospital.test', 'SUPER_ADMIN', ADMIN_PERMS),
        account(IDS.HA, 'ha@hospital.test', 'HOSPITAL_ADMIN', ADMIN_PERMS.filter(k => k !== 'staff:read_self')),
        // An older database may still give HR Manager the write permissions: the role check must hold anyway.
        account(IDS.HR, 'hr@hospital.test', 'HR_MANAGER', ADMIN_PERMS),
        account(IDS.REC, 'rec@hospital.test', 'RECEPTIONIST', ['doctors:read']),
        account(IDS.SUP_USER, 'pharm@hospital.test', 'PHARMACIST', [], { employeeId: EMP.SUPPORT }),
        account(IDS.HA2, 'ha2@hospital.test', 'HOSPITAL_ADMIN', [], { employeeId: EMP.ADMIN }),
        account(IDS.ORPHAN, 'orphan@hospital.test', 'RECEPTIONIST', [], {}),
        account('99999999-9999-4999-8999-999999999999', 'taken@hospital.test', 'RECEPTIONIST', [])
    ];

    const withAccount = e => ({ ...e, account: db.users.find(u => u.employeeId === e.id) || null });
    const attachRole = u => { u.role = { ...(db.users.find(x => x.roleId === u.roleId)?.role || ROLES[Object.keys(ROLES).find(k => ROLES[k].id === u.roleId)]), }; return u; };

    const prisma = {
        userAccount: {
            findUnique: async ({ where, select }) => { db.selects.push(select); return db.users.find(u => (where.id ? u.id === where.id : u.email === where.email)) || null; },
            create: async ({ data }) => {
                if (db.users.some(u => u.employeeId && u.employeeId === data.employeeId)) throw Object.assign(new Error('unique'), { code: 'P2002' });
                const roleKey = Object.keys(ROLES).find(k => ROLES[k].id === data.roleId);
                const row = { id: U(9), failedLoginCount: 0, lockedUntil: null, lastLoginAt: null, createdAt: new Date(), tokenVersion: 0, employee: null, ...data, role: { ...ROLES[roleKey], permissions: [] } };
                db.users.push(row);
                return row;
            },
            update: async ({ where, data }) => {
                const u = db.users.find(x => x.id === where.id);
                for (const [k, v] of Object.entries(data)) u[k] = v && typeof v === 'object' && 'increment' in v ? u[k] + v.increment : v;
                if (data.roleId) { const key = Object.keys(ROLES).find(k => ROLES[k].id === data.roleId); u.role = { ...ROLES[key], permissions: [] }; }
                return { ...u };
            }
        },
        employee: {
            findUnique: async ({ where }) => { const e = db.employees.find(x => x.id === where.id); return e ? withAccount(e) : null; },
            findMany: async ({ where, skip = 0, take = 100 }) => db.employees
                .filter(e => (!where.type || e.type === where.type) && (!where.id || e.id === where.id))
                .map(withAccount).slice(skip, skip + take),
            count: async () => db.employees.length
        },
        role: { findUnique: async ({ where }) => ROLES[where.key] || null },
        refreshToken: {
            create: async ({ data }) => { const row = { id: `t${db.tokens.length + 1}`, revokedAt: null, createdAt: new Date(), ...data }; db.tokens.push(row); return row; },
            updateMany: async ({ where, data }) => {
                let count = 0;
                for (const t of db.tokens) if ((where.userId === undefined || t.userId === where.userId) && (where.revokedAt !== null || t.revokedAt === null)) { Object.assign(t, data); count++; }
                return { count };
            }
        },
        passwordResetToken: {
            updateMany: async ({ where, data }) => {
                let count = 0;
                for (const t of db.resetTokens) if (t.userId === where.userId && t.usedAt === null) { Object.assign(t, data); count++; }
                return { count };
            }
        },
        auditLog: { create: async ({ data }) => { db.audits.push(data); } },
        $transaction: async fn => fn(prisma)
    };

    void attachRole;

    return { db, prisma };
}

async function setup() {
    const { db, prisma } = makeDb();
    installFakePrisma(prisma);
    const server = await startApp(freshRequire('../src/app'));

    const as = userId => {
        const user = db.users.find(u => u.id === userId);
        const token = jwt.sign({ tokenVersion: user.tokenVersion }, process.env.JWT_ACCESS_SECRET, {
            subject: userId, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
        });

        return {
            token,
            call: (method, path, body) => fetch(`${server.base}/api/staff${path}`, {
                method,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
        };
    };

    return { db, server, as };
}

const login = (server, email, password) => fetch(`${server.base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password })
});

// ---- Who may do what ---------------------------------------------------------

test('accounts: roles without staff:read cannot list; HR Manager can read but cannot change anything', async () => {
    const { db, server, as } = await setup();
    try {
        assert.equal((await as(IDS.REC).call('GET', '/accounts')).status, 403);

        const hr = as(IDS.HR);
        assert.equal((await hr.call('GET', '/accounts')).status, 200, 'HR reads');

        const attempts = [
            ['POST', `/${EMP.DOC}/account`, { role: 'DOCTOR' }],
            ['PATCH', `/accounts/${IDS.SUP_USER}`, { isActive: false }],
            ['POST', `/accounts/${IDS.SUP_USER}/reset-password`],
            ['POST', `/accounts/${IDS.SUP_USER}/revoke-sessions`],
            ['POST', '/', { employeeType: 'NURSE' }],
            ['PUT', `/directory/${EMP.DOC}/schedule`, { schedules: [] }]
        ];

        for (const [method, path, body] of attempts) {
            const res = await hr.call(method, path, body);
            assert.equal(res.status, 403, `${method} ${path} must be refused for HR even with the database permission`);
        }

        // nothing changed
        assert.equal(db.users.length, 8);
        assert.equal(db.users.find(u => u.id === IDS.SUP_USER).isActive, true);
    } finally { await server.close(); }
});

test('accounts: the receptionist is refused every account route', async () => {
    const { server, as } = await setup();
    try {
        const rec = as(IDS.REC);
        for (const [method, path, body] of [
            ['GET', '/accounts'], ['POST', `/${EMP.DOC}/account`, { role: 'DOCTOR' }], ['PATCH', `/accounts/${IDS.SUP_USER}`, { isActive: false }],
            ['POST', `/accounts/${IDS.SUP_USER}/reset-password`], ['POST', `/accounts/${IDS.SUP_USER}/revoke-sessions`]
        ]) {
            assert.equal((await rec.call(method, path, body)).status, 403, `${method} ${path}`);
        }
    } finally { await server.close(); }
});

test('accounts: unauthenticated requests are refused', async () => {
    const { server } = await setup();
    try {
        const res = await fetch(`${server.base}/api/staff/accounts`);
        assert.equal(res.status, 401);
    } finally { await server.close(); }
});

test('accounts: the list shows status and what this user may do, never a password hash', async () => {
    const { db, server, as } = await setup();
    try {
        const ha = await (await as(IDS.HA).call('GET', '/accounts')).json();
        const byId = Object.fromEntries(ha.data.map(row => [row.employeeId, row]));

        assert.equal(byId[EMP.DOC].account, null);
        assert.equal(byId[EMP.DOC].canCreate, true);
        assert.deepEqual(byId[EMP.DOC].assignableRoles, ['DOCTOR']);
        assert.equal(byId[EMP.INACTIVE].canCreate, false, 'a resigned employee cannot be given a login');
        assert.equal(byId[EMP.DRIVER].canCreate, false, 'drivers have no login role');
        assert.equal(byId[EMP.SUPPORT].account.role.key, 'PHARMACIST');
        assert.equal(byId[EMP.SUPPORT].canManage, true);
        assert.equal(byId[EMP.ADMIN].canManage, false, 'a Hospital Admin cannot manage another Hospital Admin');
        assert.equal(byId[EMP.ADMIN].canCreate, false);

        const sa = await (await as(IDS.SA).call('GET', '/accounts')).json();
        assert.equal(sa.data.find(row => row.employeeId === EMP.ADMIN).canManage, true, 'a Super Admin can');
        assert.equal(sa.data.find(row => row.employeeId === EMP.ADMIN).assignableRoles.includes('HOSPITAL_ADMIN'), true);

        const hr = await (await as(IDS.HR).call('GET', '/accounts')).json();
        assert.ok(hr.data.every(row => row.canManage === false && row.canCreate === false), 'HR sees but cannot act');

        const raw = JSON.stringify([ha, sa, hr]);
        for (const user of db.users) assert.ok(!raw.includes(user.passwordHash), 'no hash in the list');
        assert.ok(!/passwordHash|tokenHash/.test(raw));

        assert.equal((await as(IDS.HA).call('GET', '/accounts?type=NOPE')).status, 400);
    } finally { await server.close(); }
});

// ---- Creating a login --------------------------------------------------------

test('accounts: creating a login gives a one-time password, forces a change, and is not leaked', async () => {
    const { db, server, as } = await setup();
    try {
        const res = await as(IDS.HA).call('POST', `/${EMP.DOC}/account`, { role: 'DOCTOR' });
        const body = await res.json();

        assert.equal(res.status, 201);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.match(body.temporaryPassword, /^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);
        assert.equal(body.data.mustChangePassword, true);
        assert.equal(body.data.role.key, 'DOCTOR');
        assert.equal(body.data.email, 'doc@hospital.test', 'email is the employee email, lower-cased');

        const stored = db.users.find(u => u.employeeId === EMP.DOC);
        assert.ok(stored.passwordHash.startsWith('$2'), 'stored as a bcrypt hash');
        assert.notEqual(stored.passwordHash, body.temporaryPassword);
        assert.equal(await bcrypt.compare(body.temporaryPassword, stored.passwordHash), true);
        assert.equal(stored.mustChangePassword, true);

        // the password is not in the audit log, the stored row, or any later response
        const everything = JSON.stringify([db.audits, body.data]);
        assert.ok(!everything.includes(body.temporaryPassword));
        assert.ok(db.audits.some(a => a.action === 'STAFF_ACCOUNT_CREATE' && a.actorId === IDS.HA));
        const later = JSON.stringify(await (await as(IDS.HA).call('GET', '/accounts')).json());
        assert.ok(!later.includes(body.temporaryPassword));

        // and it really works for a first sign-in, which then demands a new password
        const signIn = await login(server, 'doc@hospital.test', body.temporaryPassword);
        const signInBody = await signIn.json();
        assert.equal(signIn.status, 200);
        assert.equal(signInBody.user.mustChangePassword, true);
        assert.equal(signInBody.user.role, 'DOCTOR');
    } finally { await server.close(); }
});

test('accounts: creation is refused for the wrong role, wrong person or missing record', async () => {
    const { db, server, as } = await setup();
    try {
        const ha = as(IDS.HA);

        assert.equal((await ha.call('POST', `/${EMP.DOC}/account`, { role: 'RECEPTIONIST' })).status, 403, 'doctor must get the doctor role');
        assert.equal((await ha.call('POST', `/${EMP.DOC}/account`, { role: 'SUPER_ADMIN' })).status, 400, 'super admin is never assignable');
        assert.equal((await ha.call('POST', `/${EMP.DOC}/account`, { role: 'PATIENT' })).status, 400, 'patient role is never assignable');
        assert.equal((await ha.call('POST', `/${EMP.DOC}/account`, {})).status, 400);
        assert.equal((await ha.call('POST', `/${EMP.ADMIN}/account`, { role: 'HOSPITAL_ADMIN' })).status, 409, 'already has one');
        assert.equal((await ha.call('POST', `/${EMP.DRIVER}/account`, { role: 'RECEPTIONIST' })).status, 403);
        assert.equal((await ha.call('POST', `/${EMP.INACTIVE}/account`, { role: 'DOCTOR' })).status, 409);
        assert.equal((await ha.call('POST', `/${EMP.SUPPORT}/account`, { role: 'PHARMACIST' })).status, 409);
        assert.equal((await ha.call('POST', `/${EMP.TAKEN_EMAIL}/account`, { role: 'NURSE' })).status, 409, 'email already used by another account');
        assert.equal((await ha.call('POST', `/${U(70)}/account`, { role: 'NURSE' })).status, 404);
        assert.equal((await ha.call('POST', '/not-a-uuid/account', { role: 'NURSE' })).status, 400);

        assert.equal(db.users.length, 8, 'no account was created by any refused request');
        assert.ok(db.audits.some(a => a.action === 'STAFF_ACCOUNT_DENIED'));
    } finally { await server.close(); }
});

test('accounts: only a Super Admin can create a Hospital Admin login', async () => {
    const { db, server, as } = await setup();
    try {
        // remove the existing admin account so the employee is eligible
        db.users = db.users.filter(u => u.id !== IDS.HA2);

        assert.equal((await as(IDS.HA).call('POST', `/${EMP.ADMIN}/account`, { role: 'HOSPITAL_ADMIN' })).status, 403);
        assert.equal(db.users.some(u => u.employeeId === EMP.ADMIN), false);

        const res = await as(IDS.SA).call('POST', `/${EMP.ADMIN}/account`, { role: 'HOSPITAL_ADMIN' });
        assert.equal(res.status, 201);
        assert.equal((await res.json()).data.role.key, 'HOSPITAL_ADMIN');
    } finally { await server.close(); }
});

// ---- Activate, deactivate, role, unlock --------------------------------------

test('accounts: deactivating ends sessions at once; activating restores and clears a lock', async () => {
    const { db, server, as } = await setup();
    try {
        const target = db.users.find(u => u.id === IDS.SUP_USER);
        const targetClient = as(IDS.SUP_USER); // an access token issued before the change
        db.tokens.push({ id: 't1', userId: IDS.SUP_USER, revokedAt: null }, { id: 't2', userId: IDS.SUP_USER, revokedAt: null }, { id: 't3', userId: IDS.HA, revokedAt: null });

        const off = await as(IDS.HA).call('PATCH', `/accounts/${IDS.SUP_USER}`, { isActive: false });
        assert.equal(off.status, 200);
        assert.equal(target.isActive, false);
        assert.equal(target.tokenVersion, 1);
        assert.equal(db.tokens.filter(t => t.userId === IDS.SUP_USER && t.revokedAt === null).length, 0, 'every session ended');
        assert.equal(db.tokens.find(t => t.userId === IDS.HA).revokedAt, null, 'other users untouched');
        assert.equal((await targetClient.call('GET', '/directory')).status, 401, 'the old access token stops working');
        assert.ok(db.audits.some(a => a.action === 'STAFF_ACCOUNT_UPDATE' && /deactivated/.test(a.summary)));

        target.failedLoginCount = 5;
        target.lockedUntil = new Date(Date.now() + 600000);
        const on = await as(IDS.HA).call('PATCH', `/accounts/${IDS.SUP_USER}`, { isActive: true });
        assert.equal(on.status, 200);
        assert.equal(target.isActive, true);
        assert.equal(target.lockedUntil, null);
        assert.equal(target.failedLoginCount, 0);
    } finally { await server.close(); }
});

test('accounts: unlock clears a lockout without touching anything else', async () => {
    const { db, server, as } = await setup();
    try {
        const target = db.users.find(u => u.id === IDS.SUP_USER);
        target.failedLoginCount = 5;
        target.lockedUntil = new Date(Date.now() + 600000);

        assert.equal((await as(IDS.HA).call('PATCH', `/accounts/${IDS.SUP_USER}`, { unlock: true })).status, 200);
        assert.equal(target.lockedUntil, null);
        assert.equal(target.failedLoginCount, 0);
        assert.equal(target.tokenVersion, 0, 'sessions are not ended by an unlock');
        assert.equal(target.isActive, true);
    } finally { await server.close(); }
});

test('accounts: role changes follow the staff type, end old sessions, and are audited', async () => {
    const { db, server, as } = await setup();
    try {
        db.tokens.push({ id: 't1', userId: IDS.SUP_USER, revokedAt: null });
        const ha = as(IDS.HA);

        assert.equal((await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, { role: 'DOCTOR' })).status, 403, 'a pharmacy employee cannot become a doctor');
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, { role: 'HOSPITAL_ADMIN' })).status, 403, 'HA cannot grant admin');
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, { role: 'SUPER_ADMIN' })).status, 400);
        assert.equal(db.users.find(u => u.id === IDS.SUP_USER).role.key, 'PHARMACIST');

        const ok = await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, { role: 'ACCOUNTANT' });
        assert.equal(ok.status, 200);
        assert.equal((await ok.json()).data.role.key, 'ACCOUNTANT');
        assert.equal(db.tokens[0].revokedAt instanceof Date, true);
        const audit = db.audits.find(a => a.action === 'STAFF_ACCOUNT_UPDATE');
        assert.deepEqual(audit.before.role, 'PHARMACIST');
        assert.deepEqual(audit.after.role, 'ACCOUNTANT');
    } finally { await server.close(); }
});

test('accounts: empty or unexpected update bodies are rejected', async () => {
    const { db, server, as } = await setup();
    try {
        const ha = as(IDS.HA);
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, {})).status, 400);
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, { passwordHash: 'x' })).status, 400);
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.SUP_USER}`, { email: 'a@b.c' })).status, 400);
        assert.equal((await ha.call('PATCH', '/accounts/not-a-uuid', { isActive: false })).status, 400);
        assert.equal((await ha.call('PATCH', `/accounts/${U(60)}`, { isActive: false })).status, 404);
        assert.equal(db.users.find(u => u.id === IDS.SUP_USER).passwordHash.startsWith('$2'), true);
    } finally { await server.close(); }
});

// ---- Protection --------------------------------------------------------------

test('accounts: the Super Admin account is protected, even from itself and other Super Admins', async () => {
    const { db, server, as } = await setup();
    try {
        const second = account(U(10), 'sa2@hospital.test', 'SUPER_ADMIN', ADMIN_PERMS);
        db.users.push(second);
        const before = JSON.stringify(db.users.filter(u => u.role.key === 'SUPER_ADMIN'));

        for (const actor of [IDS.HA, IDS.SA, U(10)]) {
            const client = as(actor);
            const target = actor === IDS.SA ? IDS.SA : IDS.SA; // the main Super Admin
            for (const [method, path, body] of [
                ['PATCH', `/accounts/${target}`, { isActive: false }],
                ['PATCH', `/accounts/${target}`, { role: 'RECEPTIONIST' }],
                ['PATCH', `/accounts/${target}`, { unlock: true }],
                ['POST', `/accounts/${target}/reset-password`],
                ['POST', `/accounts/${target}/revoke-sessions`]
            ]) {
                assert.equal((await client.call(method, path, body)).status, 403, `${method} ${path} as ${actor}`);
            }
        }

        assert.equal(JSON.stringify(db.users.filter(u => u.role.key === 'SUPER_ADMIN')), before, 'Super Admin rows are unchanged');
        assert.ok(db.users.filter(u => u.role.key === 'SUPER_ADMIN' && u.isActive).length >= 1, 'an active Super Admin always remains');
        assert.ok(db.audits.some(a => a.action === 'STAFF_ACCOUNT_DENIED' && /protected/.test(a.summary)));
    } finally { await server.close(); }
});

test('accounts: nobody can change their own account, or an account without an employee record', async () => {
    const { db, server, as } = await setup();
    try {
        const ha = as(IDS.HA);
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.HA}`, { isActive: false })).status, 403);
        assert.equal((await ha.call('POST', `/accounts/${IDS.HA}/reset-password`)).status, 403);
        assert.equal((await ha.call('PATCH', `/accounts/${IDS.ORPHAN}`, { isActive: false })).status, 403);
        assert.equal(db.users.find(u => u.id === IDS.HA).isActive, true);
        assert.equal(db.users.find(u => u.id === IDS.ORPHAN).isActive, true);
    } finally { await server.close(); }
});

test('accounts: Hospital Admin accounts can be managed only by a Super Admin', async () => {
    const { db, server, as } = await setup();
    try {
        assert.equal((await as(IDS.HA).call('PATCH', `/accounts/${IDS.HA2}`, { isActive: false })).status, 403);
        assert.equal(db.users.find(u => u.id === IDS.HA2).isActive, true);
        assert.equal((await as(IDS.SA).call('PATCH', `/accounts/${IDS.HA2}`, { isActive: false })).status, 200);
        assert.equal(db.users.find(u => u.id === IDS.HA2).isActive, false);
    } finally { await server.close(); }
});

// ---- Password reset and sessions ---------------------------------------------

test('accounts: reset issues a new one-time password, ends every session and forces a change', async () => {
    const { db, server, as } = await setup();
    try {
        const target = db.users.find(u => u.id === IDS.SUP_USER);
        const oldHash = target.passwordHash;
        const oldAccessClient = as(IDS.SUP_USER);

        target.failedLoginCount = 4;
        target.lockedUntil = new Date(Date.now() + 600000);
        db.tokens.push({ id: 't1', userId: IDS.SUP_USER, revokedAt: null }, { id: 't2', userId: IDS.SUP_USER, revokedAt: null }, { id: 't9', userId: IDS.HA, revokedAt: null });
        db.resetTokens.push({ userId: IDS.SUP_USER, usedAt: null }, { userId: IDS.HA, usedAt: null });

        const res = await as(IDS.HA).call('POST', `/accounts/${IDS.SUP_USER}/reset-password`);
        const body = await res.json();

        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.match(body.temporaryPassword, /^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);

        assert.notEqual(target.passwordHash, oldHash);
        assert.equal(await bcrypt.compare(body.temporaryPassword, target.passwordHash), true);
        assert.equal(await bcrypt.compare('Old-Password-12345', target.passwordHash), false, 'the old password no longer works');
        assert.equal(target.mustChangePassword, true);
        assert.equal(target.tokenVersion, 1);
        assert.equal(target.lockedUntil, null);
        assert.equal(target.failedLoginCount, 0);
        assert.equal(db.tokens.filter(t => t.userId === IDS.SUP_USER && t.revokedAt === null).length, 0);
        assert.equal(db.tokens.find(t => t.id === 't9').revokedAt, null, 'another user\'s session is untouched');
        assert.equal(db.resetTokens.find(t => t.userId === IDS.SUP_USER).usedAt instanceof Date, true, 'emailed reset links are invalidated');
        assert.equal(db.resetTokens.find(t => t.userId === IDS.HA).usedAt, null);
        assert.equal((await oldAccessClient.call('GET', '/directory')).status, 401, 'the old access token is dead');

        assert.ok(!JSON.stringify(db.audits).includes(body.temporaryPassword), 'never written to the audit log');
        assert.ok(db.audits.some(a => a.action === 'STAFF_ACCOUNT_PASSWORD_RESET' && a.entityId === IDS.SUP_USER));

        const signIn = await login(server, 'pharm@hospital.test', body.temporaryPassword);
        assert.equal(signIn.status, 200);
        assert.equal((await signIn.json()).user.mustChangePassword, true);
        assert.equal((await login(server, 'pharm@hospital.test', 'Old-Password-12345')).status, 401);

        // a second reset gives a different password
        const again = await (await as(IDS.HA).call('POST', `/accounts/${IDS.SUP_USER}/reset-password`)).json();
        assert.notEqual(again.temporaryPassword, body.temporaryPassword);
    } finally { await server.close(); }
});

test('accounts: ending all sessions of an account', async () => {
    const { db, server, as } = await setup();
    try {
        db.tokens.push({ id: 't1', userId: IDS.SUP_USER, revokedAt: null }, { id: 't2', userId: IDS.SUP_USER, revokedAt: null }, { id: 't3', userId: IDS.REC, revokedAt: null });

        const res = await as(IDS.HA).call('POST', `/accounts/${IDS.SUP_USER}/revoke-sessions`);
        const body = await res.json();

        assert.equal(res.status, 200);
        assert.equal(body.count, 2);
        assert.equal(db.users.find(u => u.id === IDS.SUP_USER).tokenVersion, 1);
        assert.equal(db.tokens.find(t => t.id === 't3').revokedAt, null);
        assert.ok(db.audits.some(a => a.action === 'STAFF_ACCOUNT_SESSIONS_REVOKED' && a.after.count === 2));
    } finally { await server.close(); }
});

test('accounts: untrusted browser origins are refused for changes', async () => {
    const { db, server, as } = await setup();
    try {
        const ha = as(IDS.HA);
        const res = await fetch(`${server.base}/api/staff/accounts/${IDS.SUP_USER}/reset-password`, {
            method: 'POST', headers: { Origin: 'https://evil.example', Authorization: `Bearer ${ha.token}` }
        });
        assert.equal(res.status, 403);
        assert.equal(db.users.find(u => u.id === IDS.SUP_USER).tokenVersion, 0);
    } finally { await server.close(); }
});

// ---- Supporting rules --------------------------------------------------------

test('accounts: temporary passwords are random, well-formed and meet the change-password rule', () => {
    const { generateTemporaryPassword } = freshRequire('../src/modules/staff/staff.accounts');
    const { changePasswordSchema } = freshRequire('../src/validators/auth.validator');
    const seen = new Set();

    for (let i = 0; i < 300; i++) {
        const password = generateTemporaryPassword();
        assert.match(password, /^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);
        assert.ok(!/[0Ol1I]/.test(password.replace(/-/g, '')), 'no look-alike characters');
        assert.ok(/[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password));
        assert.ok(password.length >= 12);
        seen.add(password);
    }

    assert.equal(seen.size, 300, 'no repeats');
    assert.equal(changePasswordSchema.safeParse({ currentPassword: generateTemporaryPassword(), newPassword: 'A-fresh-Password-77', confirmPassword: 'A-fresh-Password-77' }).success, true);
});

test('accounts: the permission matrix gives account management only to the two administrator roles', () => {
    const matrix = require('../prisma/permissions.matrix.json').matrix;
    const holders = key => Object.entries(matrix).filter(([, perms]) => key in perms).map(([role]) => role).sort();

    for (const key of WRITE_KEYS) assert.deepEqual(holders(key), ['HOSPITAL_ADMIN', 'SUPER_ADMIN'], key);

    assert.equal(matrix.HR_MANAGER['staff:read'], 'ALL', 'HR keeps read access to staff information');
});

test('accounts: a malformed id on the directory is now refused with 400', async () => {
    const { server, as } = await setup();
    try {
        assert.equal((await as(IDS.HA).call('GET', '/directory/not-a-uuid')).status, 400);
        assert.equal((await as(IDS.HA).call('PUT', '/directory/not-a-uuid/schedule', { schedules: [] })).status, 400);
    } finally { await server.close(); }
});

test('directory: admin can update doctor profile details with validation and audit', async () => {
    const audits = [];
    const docRow = {
        id: EMP.DOC,
        employeeCode: 'DOC-001',
        type: 'DOCTOR',
        firstName: 'Meera',
        lastName: 'Rao',
        email: 'meera@gmail.com',
        phone: '9876543210',
        status: 'ACTIVE',
        archivedAt: null,
        qualification: 'MBBS, MD',
        joiningDate: new Date('2025-01-01'),
        department: null,
        doctorProfile: {
            employeeId: EMP.DOC,
            specialization: 'General Medicine',
            experienceYears: 8,
            consultationFee: 500,
            opdRoom: 'OPD-1',
            bio: null,
            acceptsAppointments: true,
            schedules: []
        },
        nurseProfile: null
    };
    const haUser = account(IDS.HA, 'ha@hospital.test', 'HOSPITAL_ADMIN', ADMIN_PERMS);
    const recUser = account(IDS.REC, 'rec@hospital.test', 'RECEPTIONIST', ['doctors:read', 'staff:update']);

    const fake = {
        $transaction: async fn => fn(fake),
        userAccount: { findUnique: async ({ where }) => (where.id === IDS.HA ? haUser : recUser) },
        auditLog: { create: async ({ data }) => audits.push(data) },
        employee: {
            findFirst: async ({ where }) => (where.id === EMP.DOC ? docRow : null),
            findUnique: async ({ where }) => (where.id === EMP.DOC ? docRow : null),
            update: async ({ data }) => Object.assign(docRow, data)
        },
        doctorProfile: {
            update: async ({ data }) => Object.assign(docRow.doctorProfile, data)
        }
    };

    installFakePrisma(fake);
    const server = await startApp(freshRequire('../src/app'));
    const call = (user, body) => {
        const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
            subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
        });

        return fetch(`${server.base}/api/staff/directory/${EMP.DOC}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    };

    try {
        assert.equal((await call(recUser, { opdRoom: 'OPD-9' })).status, 403, 'non-admin refused');
        assert.equal((await call(haUser, { phone: '123' })).status, 400, 'invalid phone refused');
        assert.equal((await call(haUser, { email: 'meera@yahoo.com' })).status, 400, 'non-gmail email refused');
        assert.equal((await call(haUser, { firstName: 'Meera123' })).status, 400, 'digits in name refused');

        const ok = await call(haUser, { consultationFee: 750, opdRoom: 'OPD-4', experienceYears: 10 });
        const body = await ok.json();

        assert.equal(ok.status, 200);
        assert.equal(body.data.doctor.consultationFee, 750);
        assert.equal(body.data.doctor.opdRoom, 'OPD-4');
        assert.equal(body.data.doctor.experienceYears, 10);
        assert.ok(audits.some(a => a.action === 'STAFF_PROFILE_UPDATE' && a.entityId === EMP.DOC));
    } finally {
        await server.close();
    }
});

test('accounts: Super Admin can assign a Doctor as Hospital Head (HOSPITAL_ADMIN), while Hospital Admin cannot', async () => {
    const { db, server, as } = await setup();

    try {
        const sa = await (await as(IDS.SA).call('GET', '/accounts')).json();
        const saDoc = sa.data.find(row => row.employeeId === EMP.DOC);

        assert.deepEqual(saDoc.assignableRoles, ['DOCTOR', 'HOSPITAL_ADMIN']);

        assert.equal((await as(IDS.HA).call('POST', `/${EMP.DOC}/account`, { role: 'HOSPITAL_ADMIN' })).status, 403);

        const created = await as(IDS.SA).call('POST', `/${EMP.DOC}/account`, { role: 'HOSPITAL_ADMIN' });
        const createdBody = await created.json();

        assert.equal(created.status, 201);
        assert.equal(createdBody.data.role.key, 'HOSPITAL_ADMIN');

        const demote = await as(IDS.SA).call('PATCH', `/accounts/${createdBody.data.id}`, { role: 'DOCTOR' });

        assert.equal(demote.status, 200);
        assert.equal((await demote.json()).data.role.key, 'DOCTOR');

        const promote = await as(IDS.SA).call('PATCH', `/accounts/${createdBody.data.id}`, { role: 'HOSPITAL_ADMIN' });

        assert.equal(promote.status, 200);
        assert.equal((await promote.json()).data.role.key, 'HOSPITAL_ADMIN');
        assert.equal(db.users.find(u => u.id === createdBody.data.id).role.key, 'HOSPITAL_ADMIN');
    } finally {
        await server.close();
    }
});

test('accounts: only one Doctor can be assigned as Hospital Head at a time', async () => {
    const doc1Id = U(91);
    const doc2Id = U(92);
    const saUser = account(IDS.SA, 'sa@hospital.test', 'SUPER_ADMIN', ADMIN_PERMS);
    const doc1 = { id: doc1Id, employeeCode: 'DOC-1', type: 'DOCTOR', firstName: 'Anjali', lastName: 'Kulkarni', email: 'anjali@gmail.com', status: 'ACTIVE', archivedAt: null, account: null };
    const doc2 = { id: doc2Id, employeeCode: 'DOC-2', type: 'DOCTOR', firstName: 'Sandeep', lastName: 'Iyer', email: 'sandeep@gmail.com', status: 'ACTIVE', archivedAt: null, account: null };
    const users = [saUser];
    const employees = [doc1, doc2];
    const audits = [];

    const fake = {
        $transaction: async fn => fn(fake),
        auditLog: { create: async ({ data }) => audits.push(data) },
        role: { findUnique: async ({ where }) => ROLES[where.key] || null },
        employee: {
            findUnique: async ({ where }) => employees.find(e => e.id === where.id) || null,
            findMany: async () => employees,
            count: async () => employees.length
        },
        userAccount: {
            findUnique: async ({ where }) => {
                const u = where.email ? users.find(x => x.email === where.email) : users.find(x => x.id === where.id);
                return u ? { ...u, role: { ...(ROLES[u.role.key] || u.role), permissions: u.role?.permissions || [] } } : null;
            },
            findFirst: async ({ where }) => {
                const match = users.find(u =>
                    u.role?.key === 'HOSPITAL_ADMIN' &&
                    (!where?.id?.not || u.id !== where.id.not) &&
                    employees.some(e => e.id === u.employeeId && e.type === 'DOCTOR' && !e.archivedAt)
                );
                return match ? { id: match.id, employeeId: match.employeeId, displayName: match.displayName } : null;
            },
            create: async ({ data }) => {
                const role = Object.values(ROLES).find(r => r.id === data.roleId);
                const created = { id: U(users.length + 20), ...data, role, createdAt: new Date() };
                users.push(created);
                const emp = employees.find(e => e.id === data.employeeId);
                if (emp) emp.account = created;
                return created;
            },
            update: async ({ where, data }) => {
                const u = users.find(x => x.id === where.id);
                if (data.roleId) u.role = Object.values(ROLES).find(r => r.id === data.roleId);
                Object.assign(u, data);
                return u;
            }
        },
        refreshToken: { updateMany: async () => ({ count: 0 }) }
    };

    installFakePrisma(fake);
    const server = await startApp(freshRequire('../src/app'));
    const saToken = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: IDS.SA, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
    const call = (method, path, body) => fetch(`${server.base}/api/staff${path}`, {
        method,
        headers: { Authorization: `Bearer ${saToken}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    });

    try {
        assert.equal((await call('POST', `/${doc1Id}/account`, { role: 'HOSPITAL_ADMIN' })).status, 201);
        assert.equal((await call('POST', `/${doc2Id}/account`, { role: 'HOSPITAL_ADMIN' })).status, 409, 'second doctor cannot also become Hospital Head');
        assert.equal((await call('POST', `/${doc2Id}/account`, { role: 'DOCTOR' })).status, 201);
        assert.equal((await call('PATCH', `/accounts/${doc2.account.id}`, { role: 'HOSPITAL_ADMIN' })).status, 409, 'promoting second doctor is also refused');

        const listBody = await (await call('GET', '/accounts')).json();
        const doc2Row = listBody.data.find(row => row.employeeId === doc2Id);
        assert.deepEqual(doc2Row.assignableRoles, ['DOCTOR']);

        // Demoting doc1 frees the Hospital Head slot for doc2
        assert.equal((await call('PATCH', `/accounts/${doc1.account.id}`, { role: 'DOCTOR' })).status, 200);
        assert.equal((await call('PATCH', `/accounts/${doc2.account.id}`, { role: 'HOSPITAL_ADMIN' })).status, 200);
    } finally {
        await server.close();
    }
});
