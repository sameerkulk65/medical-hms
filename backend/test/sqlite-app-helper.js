// Sets up the REAL application (routes, services, authentication, permissions) on a REAL temporary SQLite database,
// for test/sqlite-app.test.js. Nothing is faked: the services run their actual queries against the migrated file.
//
// The only substitution is the usual one: the application's database module is replaced by a client that points at
// the temporary file (with the same date-only extension the application uses), because the project's own generated
// Prisma client is still the PostgreSQL one until the database is switched over.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const { createTemporaryDatabase } = require('./sqlite-helper');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const PASSWORD = 'Correct-Horse-Battery-1';
let counter = 0;
const uniq = prefix => `${prefix}${++counter}${Math.random().toString(36).slice(2, 6)}`;

async function seedAccessControl(prisma) {
    const matrix = require('../prisma/permissions.matrix.json');

    await prisma.role.createMany({ data: matrix.roles.map(key => ({ key, name: key.replace(/_/g, ' '), isSystem: true })) });
    await prisma.permission.createMany({ data: matrix.permissions.map(item => ({ key: item.key, module: item.module, description: item.description })) });

    const roles = new Map((await prisma.role.findMany()).map(role => [role.key, role.id]));
    const permissions = new Map((await prisma.permission.findMany()).map(permission => [permission.key, permission.id]));
    const rows = [];

    for (const [roleKey, granted] of Object.entries(matrix.matrix)) {
        for (const [permissionKey, scope] of Object.entries(granted)) rows.push({ roleId: roles.get(roleKey), permissionId: permissions.get(permissionKey), scope });
    }

    await prisma.rolePermission.createMany({ data: rows });

    return roles;
}

async function startRealApp() {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-docs-real-'));

    process.env.DOCUMENT_STORAGE_DIR = storage;

    const db = await createTemporaryDatabase({ prefix: 'hms-sqlite-app-' });
    const savedUrl = process.env.DATABASE_URL;

    process.env.DATABASE_URL = db.url; // read by the health check (it reports a tag of this path, never the path)
    const { Prisma } = require(path.join(db.dir, 'client'));
    const { dateOnlyExtension } = require('../src/config/dateOnly');
    const { applyConnectionSettings } = require('../src/config/database.settings');
    const prisma = db.prisma.$extends(dateOnlyExtension(Prisma));

    await applyConnectionSettings(prisma);

    const roles = await seedAccessControl(prisma);

    installFakePrisma(prisma);

    const server = await startApp(freshRequire('../src/app'));

    // a user directly in the database (test setup only)
    async function createUser({ role, email = `${uniq('u')}@hospital.test`, employeeId = null, mustChangePassword = false }) {
        return prisma.userAccount.create({
            data: { email, passwordHash: bcrypt.hashSync(PASSWORD, 4), displayName: email.split('@')[0], roleId: roles.get(role), employeeId, mustChangePassword }
        });
    }

    async function createEmployee(type, extra = {}) {
        return prisma.employee.create({
            data: {
                employeeCode: uniq('E'), type, firstName: 'Test', lastName: uniq('Person'), email: `${uniq('e')}@hospital.test`, phone: '9000000000',
                joiningDate: new Date('2026-01-01T00:00:00Z'), ...extra
            }
        });
    }

    async function createDoctor() {
        const employee = await createEmployee('DOCTOR');

        await prisma.doctorProfile.create({ data: { employeeId: employee.id, specialization: 'General Medicine', medicalRegistrationNumber: uniq('MR') } });

        return employee;
    }

    async function createNurse() {
        const employee = await createEmployee('NURSE');

        await prisma.nurseProfile.create({ data: { employeeId: employee.id } });

        return employee;
    }

    // HTTP client for one signed-in user
    async function signIn(email, password = PASSWORD) {
        const res = await fetch(`${server.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
        const body = await res.json();

        if (res.status !== 200) throw new Error(`Sign-in failed for ${email}: ${res.status} ${JSON.stringify(body)}`);

        const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
        const call = async (method, url, payload, headers = {}) => {
            const response = await fetch(`${server.base}/api${url}`, {
                method,
                headers: { Authorization: `Bearer ${body.accessToken}`, Cookie: cookie, ...(payload === undefined || Buffer.isBuffer(payload) ? {} : { 'Content-Type': 'application/json' }), ...headers },
                body: payload === undefined ? undefined : Buffer.isBuffer(payload) ? payload : JSON.stringify(payload)
            });
            const text = await response.text();
            let json = null;

            try { json = JSON.parse(text); } catch { /* not JSON (CSV, file) */ }

            return { status: response.status, body: json, text, headers: response.headers };
        };

        return { call, token: body.accessToken, cookie, user: body.user };
    }

    // One Super Admin session for the whole file: the application limits sign-ins to 20 per 15 minutes per address.
    let adminSession = null;

    async function admin() {
        if (!adminSession) {
            const user = await createUser({ role: 'SUPER_ADMIN' });

            adminSession = { ...(await signIn(user.email)), userId: user.id, email: user.email };
        }

        return adminSession;
    }

    return {
        db, prisma, server, roles, createUser, createEmployee, createDoctor, createNurse, signIn, admin, PASSWORD, uniq,
        async close() {
            await server.close();
            await db.close();
            fs.rmSync(storage, { recursive: true, force: true });
            delete process.env.DOCUMENT_STORAGE_DIR;

            if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl;
        }
    };
}

module.exports = { startRealApp, PASSWORD, uniq };
