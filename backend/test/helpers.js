// Test helpers. Tests never touch a real database or .env: the database module
// is replaced with an in-memory fake before the application is loaded.
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-only-secret-not-used-anywhere-else-0123456789';

const databasePath = require.resolve('../src/config/database');

// Install a fake prisma object. `fake` is mutated by individual tests.
function installFakePrisma(fake) {
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: fake,
        children: [],
        paths: []
    };
}

// Reload a module (and everything under src) after the fake is installed.
function freshRequire(relativePath) {
    const target = path.resolve(__dirname, relativePath);

    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(path.resolve(__dirname, '../src')) && key !== databasePath) {
            delete require.cache[key];
        }
    }

    return require(target);
}

async function startApp(app) {
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });

    const { port } = server.address();

    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise(resolve => server.close(resolve))
    };
}

module.exports = { installFakePrisma, freshRequire, startApp };
