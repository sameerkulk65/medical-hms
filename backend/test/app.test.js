const test = require('node:test');
const assert = require('node:assert/strict');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

installFakePrisma({});

test('error mapping', () => {
    const { mapError } = freshRequire('../src/middleware/error.middleware');
    const { HttpError } = freshRequire('../src/utils/http-error');

    assert.equal(mapError(new HttpError(409, 'Taken')).status, 409);
    assert.equal(mapError(new Error('secret db detail')).status, 500);
    assert.equal(mapError(new Error('secret db detail')).message, 'Internal server error.');

    const prismaError = Object.assign(new Error('x'), {
        name: 'PrismaClientKnownRequestError',
        code: 'P2002'
    });
    assert.equal(mapError(prismaError).status, 409);

    const notFound = Object.assign(new Error('x'), {
        name: 'PrismaClientKnownRequestError',
        code: 'P2025'
    });
    assert.equal(mapError(notFound).status, 404);
});

test('health, unknown route, bad JSON and security headers', async () => {
    const app = freshRequire('../src/app');
    const server = await startApp(app);

    try {
        const health = await fetch(`${server.base}/api/health`);
        assert.equal(health.status, 200);
        assert.equal(health.headers.get('cache-control'), 'no-store');
        assert.equal(health.headers.get('x-powered-by'), null);

        const missing = await fetch(`${server.base}/api/nope`);
        assert.equal(missing.status, 404);

        const bad = await fetch(`${server.base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{not json'
        });
        assert.equal(bad.status, 400);
        assert.equal((await bad.json()).message, 'Request body is not valid JSON.');
    } finally {
        await server.close();
    }
});

test('protected routes reject missing tokens', async () => {
    const app = freshRequire('../src/app');
    const server = await startApp(app);

    try {
        for (const url of ['/api/patients', '/api/staff', '/api/appointments', '/api/dashboard']) {
            const response = await fetch(`${server.base}${url}`);
            assert.equal(response.status, 401, url);
        }
    } finally {
        await server.close();
    }
});

test('environment validation never prints values', () => {
    const { validateEnv } = freshRequire('../src/config/env');
    const saved = { ...process.env };

    try {
        delete process.env.DATABASE_URL;
        assert.throws(() => validateEnv(), /DATABASE_URL/);

        // a PostgreSQL address left over from the earlier setup must stop the server, naming the SQLite requirement
        process.env.DATABASE_URL = 'postgresql://user:secretpw@host.example/db';
        process.env.JWT_ACCESS_SECRET = 'short';
        assert.throws(() => validateEnv(), error => /SQLite/.test(error.message) && !error.message.includes('secretpw'));

        process.env.DATABASE_URL = 'file:C:/example/test.db';
        const warnings = validateEnv();
        assert.ok(warnings.some(w => w.includes('shorter than 32')));
        assert.ok(!warnings.join(' ').includes('short"'));
    } finally {
        process.env = saved;
    }
});
