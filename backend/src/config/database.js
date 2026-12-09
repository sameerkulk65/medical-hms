const { PrismaClient, Prisma } = require('@prisma/client');

const { isSqliteUrl, runtimeUrl } = require('./sqlite');
const { dateOnlyExtension } = require('./dateOnly');

// One connection to the local SQLite file. SQLite has a single writer, and its per-connection settings (see
// database.settings.js) must stay in force, so the pool is limited to one connection. The address is made
// absolute, so the application and "prisma migrate deploy" always use the same file.
function datasourceUrl() {
    const raw = process.env.DATABASE_URL;

    // An unusual value is left for Prisma (and validateEnv at start-up) to report.
    return isSqliteUrl(raw) ? runtimeUrl(raw) : undefined;
}

const client = new PrismaClient({
    datasourceUrl: datasourceUrl(),
    log: process.env.NODE_ENV === 'development'
        ? ['warn', 'error']
        : ['error']
});

// Date-only columns are cut to midnight UTC on every write (see dateOnly.js), as PostgreSQL's DATE type did.
const prisma = client.$extends(dateOnlyExtension(Prisma));

module.exports = prisma;
