// Runs the real command-line tools (npm run db:check, npm run db:backup) as separate programs against a temporary
// SQLite database. Calling their functions directly is not enough: the first real backup run found a mistake that
// only the command-line path had (a read-only setting that SQLite does not allow for VACUUM INTO).
//
// These tests use the project's INSTALLED Prisma client, so it must be the SQLite one (run "npx prisma generate").
// DATABASE_URL is always passed explicitly, so the tools can never be pointed at the real database from here.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createTemporaryDatabase, forward, BACKEND } = require('./sqlite-helper');

const clientSchema = path.join(BACKEND, 'node_modules', '.prisma', 'client', 'schema.prisma');
const installedProvider = fs.existsSync(clientSchema) ? (fs.readFileSync(clientSchema, 'utf8').match(/datasource db \{[^}]*provider\s*=\s*"(\w+)"/) || [])[1] : null;
const skip = installedProvider === 'sqlite' ? false : `the installed Prisma client is "${installedProvider}", not sqlite: run npx prisma generate in backend/`;

let db;

test.before(async () => { if (!skip) db = await createTemporaryDatabase({ prefix: 'hms-sqlite-cli-' }); });
test.after(async () => { if (db) await db.close(); });

function tool(script, args, url) {
    const result = spawnSync(process.execPath, [path.join(BACKEND, 'scripts', script), ...args], {
        cwd: BACKEND,
        env: { ...process.env, DATABASE_URL: url, NODE_ENV: 'test' },
        encoding: 'utf8',
        timeout: 60000
    });

    return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('db:check reports a healthy database as all clear and does not change the file', { skip }, () => {
    const before = sha(db.dbPath);
    const migrationsOnDisk = fs.readdirSync(path.join(BACKEND, 'prisma', 'migrations'), { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .length;
    const result = tool('check-database.js', [], db.url);

    assert.equal(migrationsOnDisk, 8);
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /SQLite integrity check: ok/);
    assert.match(result.out, new RegExp(`Migrations applied: ${migrationsOnDisk}, none pending`));
    assert.match(result.out, /Protections: all present/);
    assert.match(result.out, /RESULT: all clear/);
    assert.equal(sha(db.dbPath), before, 'the check wrote nothing');
});

test('db:check exits 2 for a missing file without creating it, and rejects a PostgreSQL address', { skip }, () => {
    const missing = path.join(db.dir, 'nothing-here.db');
    const result = tool('check-database.js', [], `file:${forward(missing)}`);

    assert.equal(result.code, 2);
    assert.match(result.out, /not found/);
    assert.equal(fs.existsSync(missing), false);

    const wrong = tool('check-database.js', [], 'postgresql://user:SuperSecret@host/db');

    assert.equal(wrong.code, 2);
    assert.ok(!wrong.out.includes('SuperSecret'));
});

test('db:backup writes a verified copy, defaults to a backups folder beside the database, and never overwrites', { skip }, () => {
    const target = path.join(db.dir, 'copies', 'first.db');
    const first = tool('backup-database.js', ['--to', target], db.url);

    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /Integrity check of the copy: ok/);
    assert.ok(fs.statSync(target).size > 100000);

    const again = tool('backup-database.js', ['--to', target], db.url);

    assert.equal(again.code, 2, 'a second run on the same file is refused');
    assert.match(again.out, /Refusing to overwrite/);

    const defaulted = tool('backup-database.js', [], db.url);

    assert.equal(defaulted.code, 0, defaulted.out);

    const made = fs.readdirSync(path.join(db.dir, 'backups'));

    assert.equal(made.length, 1);
    assert.match(made[0], /^medicare-\d{8}-\d{6}\.db$/);
});

test('db:backup refuses a missing database and leaves no empty file behind', { skip }, () => {
    const missing = path.join(db.dir, 'gone.db');
    const target = path.join(db.dir, 'copies', 'never.db');
    const result = tool('backup-database.js', ['--to', target], `file:${forward(missing)}`);

    assert.equal(result.code, 2);
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(missing), false);
});

test('db:check exits 1 and names the problem when a protection has been dropped', { skip }, async () => {
    await db.run('DROP TRIGGER trg_audit_no_update');

    const result = tool('check-database.js', [], db.url);

    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /trigger trg_audit_no_update/);
    assert.match(result.out, /need attention/);
});
