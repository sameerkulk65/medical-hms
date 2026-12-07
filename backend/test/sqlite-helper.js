// Builds a REAL, temporary SQLite database for the integrity tests.
//
// What it does, in a private folder under the operating system's temp directory:
//   1. copies prisma/schema.prisma and prisma/migrations there;
//   2. generates a Prisma client for that copy (the project's own installed client is not touched);
//   3. applies the migrations with "prisma migrate deploy", exactly as the real database will get them;
//   4. connects with one connection, so that PRAGMA settings stay in force.
//
// It never reads backend/.env (so no Neon credentials are loaded), never connects to Neon, and never
// touches backend/prisma/dev.db or C:\ProgramData\MedicareHMS. The folder is removed afterwards.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const BACKEND = path.resolve(__dirname, '..');
const PRISMA_CLI = path.join(BACKEND, 'node_modules', 'prisma', 'build', 'index.js');

const forward = value => value.replace(/\\/g, '/');

// A folder is only ever removed if this helper created it: directly inside the temp directory, with our prefix.
const isOurs = (dir, prefix) => path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith(prefix);

// On Windows the Prisma engine library stays locked while this process runs, so the folder cannot always
// be deleted straight away. A small detached process finishes the job after this process has exited.
function removeLater(dir, prefix) {
    const script = `
        const fs = require('fs'), path = require('path'), os = require('os');
        const [dir, prefix] = process.argv.slice(1);
        if (path.dirname(dir) !== os.tmpdir() || !path.basename(dir).startsWith(prefix)) process.exit(1);
        let tries = 0;
        (function go() {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* still locked */ }
            if (fs.existsSync(dir) && ++tries < 60) setTimeout(go, 1000);
        })();`;

    spawn(process.execPath, ['-e', script, dir, prefix], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function removeFolder(dir, prefix) {
    if (!isOurs(dir, prefix)) return;

    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        // locked engine library: finish after exit
    }

    if (fs.existsSync(dir)) removeLater(dir, prefix);
}

// Folders left behind by an earlier crashed run (older than an hour) are cleaned up first.
function removeStaleFolders(prefix) {
    for (const name of fs.readdirSync(os.tmpdir())) {
        const dir = path.join(os.tmpdir(), name);

        try {
            if (name.startsWith(prefix) && Date.now() - fs.statSync(dir).mtimeMs > 3600 * 1000) removeFolder(dir, prefix);
        } catch {
            // already gone
        }
    }
}

function runPrisma(args, cwd, env) {
    return execFileSync(process.execPath, [PRISMA_CLI, ...args], {
        cwd,
        env: { ...process.env, ...env, PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1', NO_COLOR: '1' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120000
    });
}

// Returns { prisma, dir, dbPath, url, schemaPath, run, query, close }.
async function createTemporaryDatabase({ prefix = 'hms-sqlite-' } = {}) {
    removeStaleFolders(prefix);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const dbPath = path.join(dir, 'test.db');
    const url = `file:${forward(dbPath)}`;
    const schemaPath = path.join(dir, 'schema.prisma');

    try {
        // 1. private copy of the schema (generator output redirected) and of the migrations
        const schema = fs.readFileSync(path.join(BACKEND, 'prisma', 'schema.prisma'), 'utf8')
            .replace('provider = "prisma-client-js"', `provider = "prisma-client-js"\n  output   = "${forward(path.join(dir, 'client'))}"`);

        fs.writeFileSync(schemaPath, schema);
        // HMS_TEST_MIGRATIONS_DIR lets a sabotaged copy of the migrations be tested, to prove the tests notice a missing rule
        fs.cpSync(process.env.HMS_TEST_MIGRATIONS_DIR || path.join(BACKEND, 'prisma', 'migrations'), path.join(dir, 'migrations'), { recursive: true });

        // 2 and 3. client and migrations
        const env = { DATABASE_URL: url };

        runPrisma(['generate', '--schema', schemaPath], dir, env);

        const deployed = runPrisma(['migrate', 'deploy', '--schema', schemaPath], dir, env);

        // 4. one connection, so PRAGMA settings stay in force for every statement
        const { PrismaClient } = require(path.join(dir, 'client'));
        const prisma = new PrismaClient({ datasourceUrl: `${url}?connection_limit=1`, log: [] });

        await prisma.$connect();

        return {
            prisma, dir, dbPath, url, schemaPath, deployed,
            run: (sql, ...params) => prisma.$executeRawUnsafe(sql, ...params),
            query: (sql, ...params) => prisma.$queryRawUnsafe(sql, ...params),
            async close() {
                await prisma.$disconnect();
                removeFolder(dir, prefix);
            }
        };
    } catch (error) {
        removeFolder(dir, prefix);

        throw new Error(`Could not build the temporary SQLite database: ${error.stderr || error.stdout || error.message}`);
    }
}

module.exports = { createTemporaryDatabase, runPrisma, forward, BACKEND, PRISMA_CLI };
