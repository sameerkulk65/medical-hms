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
});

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
