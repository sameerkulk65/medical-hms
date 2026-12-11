require('dotenv').config();

const { validateEnv } = require('./config/env');

try {
    validateEnv().forEach(warning => console.warn(`[config] ${warning}`));
} catch (error) {
    console.error(`[config] ${error.message}`);
    process.exit(1);
}

// Never connect before this check: connecting to a missing SQLite file would quietly create an empty database.
const { checkDatabaseFile, applyConnectionSettings, verifyDatabase, watchConnectionSettings } = require('./config/database.settings');

const fileCheck = checkDatabaseFile(process.env.DATABASE_URL);

if (!fileCheck.ok) {
    console.error(`[db] ${fileCheck.message}`);
    process.exit(1);
}

const app = require('./app');
const prisma = require('./config/database');

const PORT = process.env.PORT || 5000;

let server;
let stopWatching = () => {};

async function start() {
    await applyConnectionSettings(prisma);

    const result = await verifyDatabase(prisma);

    result.warnings.forEach(warning => console.warn(`[db] ${warning}`));

    if (!result.ok) {
        result.problems.forEach(problem => console.error(`[db] ${problem}`));
        await prisma.$disconnect();
        process.exit(1);
    }

    console.log(`[db] SQLite ready: ${result.applied} migrations applied, all integrity protections present, journal mode ${result.settings.journalMode}.`);

    const storage = await require('./modules/documents/documents.service').checkStorage();

    if (!storage.ok) {
        console.error(`[docs] ${storage.message}`);
        await prisma.$disconnect();
        process.exit(1);
    }

    if (storage.warning) console.warn(`[docs] ${storage.warning}`);

    console.log('[docs] Document storage ready.');

    server = app.listen(PORT, () => {
        console.log(
            `Medicare HMS V2 server running on http://localhost:${PORT}`
        );
    });

    stopWatching = watchConnectionSettings(prisma);
    require('./modules/whatsapp/whatsapp.service').startWorker();
}

start().catch(error => {
    console.error(`[db] Could not start: ${String(error.message).split('\n').pop()}`);
    process.exit(1);
});

// Graceful shutdown: stop accepting requests, then close the database pool.
let shuttingDown = false;

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`${signal} received. Shutting down...`);

    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();

    stopWatching();

    const finish = async () => {
        try {
            await prisma.$disconnect();
        } finally {
            process.exit(0);
        }
    };

    if (server) server.close(finish);
    else finish();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', reason => {
    console.error('Unhandled promise rejection:', reason);
});
