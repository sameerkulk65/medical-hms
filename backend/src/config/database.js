const { PrismaClient } = require('@prisma/client');

// Prisma waits only 5 s for a new connection and 10 s for a free one by default.
// Against a remote database (Neon, several seconds to open a connection) that is
// too tight and shows up as 'Internal server error' or 'Can't reach database
// server'. Longer waits are applied unless the connection string sets its own.
function tunedUrl() {
    const raw = process.env.DATABASE_URL;

    if (!raw) return undefined;

    try {
        const url = new URL(raw);

        if (!url.searchParams.has('connect_timeout')) url.searchParams.set('connect_timeout', '30');
        if (!url.searchParams.has('pool_timeout')) url.searchParams.set('pool_timeout', '60');

        return url.toString();
    } catch {
        return undefined; // leave an unusual value for Prisma to report
    }
}

const prisma = new PrismaClient({
    datasourceUrl: tunedUrl(),
    log: process.env.NODE_ENV === 'development'
        ? ['warn', 'error']
        : ['error']
});

module.exports = prisma;
