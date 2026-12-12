// Release sweep: every API route is called (a) without signing in, (b) as a role that has almost no permissions,
// and (c) with hostile/garbage input as Super Admin. No route may crash (5xx), leak a stack trace, or accept
// unauthenticated access (except the documented public routes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startRealApp } = require('./sqlite-app-helper');

const MOUNTS = {
    auth: '/auth', patients: '/patients', dashboard: '/dashboard', staff: '/staff', appointments: '/appointments',
    pharmacy: '/pharmacy', lab: '/lab', billing: '/billing', documents: '/documents', admissions: '/admissions',
    insurance: '/insurance', audit: '/audit', emr: '/emr', critical: '/critical', whatsapp: '/whatsapp'
};
const PUBLIC = [/^GET \/auth\/options/, /^POST \/auth\/register/, /^POST \/auth\/(login|refresh|forgot-password|verify-reset|reset-password|logout)/, /^POST \/whatsapp\/webhook/, /^GET \/whatsapp\/webhook/];
const DESTRUCTIVE_OK = /logout|reset/;

function discoverRoutes() {
    const routes = [];
    const dir = path.join(__dirname, '../src/modules');

    for (const [folder, mount] of Object.entries(MOUNTS)) {
        const folderPath = path.join(dir, folder);
        const files = fs.readdirSync(folderPath).filter(name => /routes?\.js$/.test(name));

        for (const file of files) {
            const source = fs.readFileSync(path.join(folderPath, file), 'utf8');
            const pattern = /router\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]*)['"`]/g;
            let match;

            while ((match = pattern.exec(source))) routes.push({ method: match[1].toUpperCase(), path: mount + (match[2] === '/' ? '' : match[2]) });
        }
    }

    return routes;
}

const fill = route => route.replace(/:[A-Za-z]+/g, '00000000-0000-0000-0000-000000000000');

let app;
const routes = discoverRoutes();

test.before(async () => { app = await startRealApp(); });
test.after(async () => { if (app) await app.close(); });

test('route discovery finds the whole API', () => {
    assert.ok(routes.length >= 150, `only ${routes.length} routes discovered`);
});

test('every protected route refuses anonymous callers and never crashes', async () => {
    const failures = [];

    for (const route of routes) {
        const key = `${route.method} ${route.path}`;

        if (PUBLIC.some(rx => rx.test(key))) continue;

        const res = await fetch(`${app.server.base}/api${fill(route.path)}`, {
            method: route.method, headers: { 'Content-Type': 'application/json' }, body: route.method === 'GET' ? undefined : '{}'
        });

        if (![401, 403].includes(res.status)) failures.push(`${key} -> ${res.status}`);
    }

    assert.deepEqual(failures, []);
});

test('a role with minimal permissions is refused (403) on admin-only routes and nothing crashes', async () => {
    const hk = await app.signIn((await app.createUser({ role: 'HOUSEKEEPING' })).email);
    const failures = [];
    const adminOnly = routes.filter(r => /^\/(audit|staff|insurance|billing)/.test(r.path) && !/sessions|me$/.test(r.path));

    for (const route of adminOnly) {
        const res = await hk.call(route.method, fill(route.path), route.method === 'GET' ? undefined : {});

        if (res.status >= 500) failures.push(`${route.method} ${route.path} -> ${res.status}`);
        if (res.status < 400) failures.push(`HOUSEKEEPING allowed on ${route.method} ${route.path} -> ${res.status}`);
    }

    assert.deepEqual(failures, []);
});

const HOSTILE = [
    {},
    { name: '<script>alert(1)</script>', firstName: '"><img src=x onerror=alert(1)>', quantity: -5, amount: -100 },
    { name: 'A'.repeat(100000), firstName: 'B'.repeat(5000), notes: 'C'.repeat(60000) },
    { name: "'; DROP TABLE Patient; --", email: 'not-an-email', phone: '12', dateOfBirth: '2999-99-99' },
    { quantity: 1e308, amount: 'abc', id: null, patientId: 'x', date: '31/02/2026' },
    { __proto__: { polluted: true }, constructor: { prototype: { polluted: true } } }
];

test('hostile input on every write route as Super Admin never causes a server error', async () => {
    const admin = await app.admin();
    const failures = [];
    const writes = routes.filter(r => r.method !== 'GET' && !DESTRUCTIVE_OK.test(r.path) && !/^\/(documents.*(upload|file)|whatsapp)/.test(r.path));

    for (const route of writes) {
        for (const payload of HOSTILE) {
            const res = await admin.call(route.method, fill(route.path), payload);

            if (res.status >= 500) failures.push(`${route.method} ${route.path} ${JSON.stringify(payload).slice(0, 50)} -> ${res.status}`);
            if (/at .*\.js:\d+|node_modules|PrismaClient|SQLITE_/.test(res.text)) failures.push(`${route.method} ${route.path} leaks internals`);
        }
    }

    assert.deepEqual(failures, []);
    assert.equal(({}).polluted, undefined, 'prototype pollution');
});

test('hostile query strings and malformed ids on every read route never cause a server error', async () => {
    const admin = await app.admin();
    const failures = [];

    for (const route of routes.filter(r => r.method === 'GET')) {
        for (const suffix of ['?page=-1&limit=999999', '?search=%27%20OR%201%3D1--', '?from=banana&to=2999-99-99', '?page=abc']) {
            const res = await admin.call('GET', fill(route.path).replace(/00000000-0000-0000-0000-000000000000/g, 'not-a-valid-id') + suffix);

            if (res.status >= 500) failures.push(`GET ${route.path}${suffix} -> ${res.status}`);
            if (/at .*\.js:\d+|node_modules|PrismaClient|SQLITE_/.test(res.text)) failures.push(`GET ${route.path} leaks internals`);
        }
    }

    assert.deepEqual(failures, []);
});

test('malformed JSON and wrong content types are rejected cleanly', async () => {
    const admin = await app.admin();
    const bad = await fetch(`${app.server.base}/api/patients`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}`, Cookie: admin.cookie }, body: '{"firstName": ' });

    assert.ok(bad.status >= 400 && bad.status < 500, `malformed JSON -> ${bad.status}`);
    assert.doesNotMatch(await bad.text(), /at .*\.js:\d+/);

    const big = await fetch(`${app.server.base}/api/patients`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` }, body: JSON.stringify({ x: 'a'.repeat(2 * 1024 * 1024) }) });

    assert.equal(big.status, 413);
});
