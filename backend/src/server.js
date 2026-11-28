require('dotenv').config();

const { validateEnv } = require('./config/env');

try {
    validateEnv().forEach(warning => console.warn(`[config] ${warning}`));
} catch (error) {
    console.error(`[config] ${error.message}`);
    process.exit(1);
}

const app = require('./app');
const prisma = require('./config/database');

const PORT = process.env.PORT || 5000;

const server = app.listen(PORT, () => {
    console.log(
        `Medicare HMS V2 server running on http://localhost:${PORT}`
    );

    warmDatabasePool();
});

// A new connection to a remote Neon database costs several seconds (TLS plus
// authentication), and pages issue queries in parallel. Opening a few connections
// at startup means the first screens do not pay that price. Best effort only.
function warmDatabasePool() {
    const size = Math.max(1, Math.min(Number(process.env.DB_WARM_CONNECTIONS || 4), 8));
    const started = Date.now();

    Promise.all(Array.from({ length: size }, () => prisma.$queryRaw`SELECT 1`))
        .then(() => console.log(`[db] ${size} database connections ready in ${Date.now() - started} ms`))
        .catch(error => console.warn(`[db] warm-up skipped: ${error.message.split('\n').pop()}`));
}

// Graceful shutdown: stop accepting requests, then close the database pool.
let shuttingDown = false;

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`${signal} received. Shutting down...`);

    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();

    server.close(async () => {
        try {
            await prisma.$disconnect();
        } finally {
            process.exit(0);
        }
    });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', reason => {
    console.error('Unhandled promise rejection:', reason);
});
