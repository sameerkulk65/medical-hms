#!/usr/bin/env node
/**
 * Container entrypoint for Medicare HMS (SQLite single-file deployment).
 *
 * Why this exists:
 * Running `npx prisma migrate deploy` unconditionally at every container start fails immediately
 * with "database is locked" during rolling updates when the previous container is still shutting down
 * or serving traffic on the shared `/data/hms.db` volume.
 *
 * Behavior:
 * 1. Ensure document storage and database parent directories exist.
 * 2. If the SQLite file already exists, inspect it read-only (PRAGMA query_only = ON + 30s busy_timeout)
 *    to see whether migrations or initial system seeding are actually pending.
 * 3. Only run `prisma migrate deploy` / `system-seed.js` when needed, retrying briefly if the database is busy.
 * 4. Load `src/server.js` directly in PID 1 so SIGTERM/SIGINT cleanly closes Prisma and releases file locks.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BACKEND_DIR = path.resolve(__dirname, '..');
process.chdir(BACKEND_DIR);

try {
    require('dotenv').config({ path: path.join(BACKEND_DIR, '.env'), quiet: true });
} catch {
    // Container environments pass variables directly via process.env.
}

const { PrismaClient } = require('@prisma/client');
const { isSqliteUrl, resolveDatabasePath, runtimeUrl } = require('../src/config/sqlite');
const { checkDatabaseFile, verifyDatabase } = require('../src/config/database.settings');

const MAX_LOCK_ATTEMPTS = 10;
const LOCK_RETRY_MS = 3000;
const LOCK_PATTERN = /database is locked|SQLITE_BUSY/i;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function ensureDirectories() {
    const docsDir = process.env.DOCUMENT_STORAGE_DIR
        ? path.resolve(BACKEND_DIR, process.env.DOCUMENT_STORAGE_DIR)
        : path.join(BACKEND_DIR, 'storage', 'patient-documents');

    fs.mkdirSync(docsDir, { recursive: true });

    if (isSqliteUrl(process.env.DATABASE_URL)) {
        const dbFile = resolveDatabasePath(process.env.DATABASE_URL);
        fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    }
}

async function inspectExistingDatabase() {
    if (!isSqliteUrl(process.env.DATABASE_URL)) {
        return { migrate: true, seed: true };
    }

    const fileCheck = checkDatabaseFile(process.env.DATABASE_URL);
    if (!fileCheck.ok) {
        return { migrate: true, seed: true };
    }

    const url = runtimeUrl(process.env.DATABASE_URL);
    const prisma = new PrismaClient({ datasourceUrl: url, log: ['error'] });

    try {
        await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 30000');
        await prisma.$queryRawUnsafe('PRAGMA query_only = ON');

        const verification = await verifyDatabase(prisma, { checkSettings: false });
        const migrate = !verification.ok;

        let seed = true;
        if (!migrate) {
            const [roleCount, permissionCount, assignmentCount, hospital, deptCount] = await Promise.all([
                prisma.role.count(),
                prisma.permission.count(),
                prisma.rolePermission.count(),
                prisma.hospitalSettings.findUnique({ where: { id: 'singleton' }, select: { id: true } }),
                prisma.department.count()
            ]);
            seed = !(roleCount >= 10 && permissionCount >= 80 && assignmentCount > 0 && hospital && deptCount > 0);
        }

        return { migrate, seed, applied: verification.applied };
    } catch (error) {
        if (LOCK_PATTERN.test(String(error.message))) {
            throw error;
        }
        return { migrate: true, seed: true };
    } finally {
        await prisma.$disconnect().catch(() => {});
    }
}

async function inspectWithRetry() {
    for (let attempt = 1; attempt <= 5; attempt++) {
        try {
            return await inspectExistingDatabase();
        } catch (error) {
            if (!LOCK_PATTERN.test(String(error.message)) || attempt === 5) {
                console.warn(`[boot] Could not pre-check database state cleanly (${error.message}); running migration check.`);
                return { migrate: true, seed: true };
            }
            console.log(`[boot] Database busy while inspecting state (attempt ${attempt}/5); waiting ${LOCK_RETRY_MS / 1000}s...`);
            await sleep(LOCK_RETRY_MS);
        }
    }
    return { migrate: true, seed: true };
}

async function runNodeStep(label, args) {
    for (let attempt = 1; attempt <= MAX_LOCK_ATTEMPTS; attempt++) {
        const res = spawnSync(process.execPath, args, {
            cwd: BACKEND_DIR,
            env: process.env,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe']
        });

        if (res.stdout) process.stdout.write(res.stdout);
        if (res.stderr) process.stderr.write(res.stderr);

        if (res.status === 0) return;

        const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
        if (LOCK_PATTERN.test(combined) && attempt < MAX_LOCK_ATTEMPTS) {
            console.warn(`[boot] ${label} hit SQLite lock (attempt ${attempt}/${MAX_LOCK_ATTEMPTS}). Retrying in ${LOCK_RETRY_MS / 1000}s...`);
            await sleep(LOCK_RETRY_MS);
            continue;
        }

        throw new Error(`${label} failed with exit code ${res.status ?? 1}.`);
    }
}

async function main() {
    ensureDirectories();

    const state = await inspectWithRetry();

    if (state.migrate) {
        console.log('[boot] Applying pending database migrations...');
        const prismaCli = path.join(BACKEND_DIR, 'node_modules', 'prisma', 'build', 'index.js');
        await runNodeStep('prisma migrate deploy', [prismaCli, 'migrate', 'deploy']);
    } else {
        console.log(`[boot] Database already has all ${state.applied} migrations and protections applied; skipping prisma migrate deploy.`);
    }

    if (state.seed) {
        console.log('[boot] Ensuring system roles, permissions, and hospital settings...');
        await runNodeStep('system-seed', [path.join(BACKEND_DIR, 'prisma', 'seed', 'system-seed.js')]);
    } else {
        console.log('[boot] System roles, permissions, and hospital settings already present; skipping seed.');
    }

    require('../src/server');
}

main().catch(error => {
    console.error(`[boot] Startup aborted: ${error.message}`);
    process.exit(1);
});
