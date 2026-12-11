// scripts/upgrade-permissions.js on a TEMPORARY SQLite database (never the real one). Each test builds the state of
// the real database before the upgrade: 9 roles, the original permissions and their assignments, and one user.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createTemporaryDatabase } = require('./sqlite-helper');
const { run, parseArgs } = require('../scripts/upgrade-permissions');
const matrix = require('../prisma/permissions.matrix.json');

// What the upgrade is expected to add: 6 permissions (with 18 assignments to existing roles) and the Housekeeping role (3 assignments).
const NEW_PERMISSIONS = ['beds:mark_clean', 'beds:request_cleaning', 'critical:read', 'critical:mark', 'critical:resolve', 'whatsapp:retry'];
const NEW_ROLE = 'HOUSEKEEPING';
const NEW_PERMISSION_ASSIGNMENTS = 18;
const HOUSEKEEPING_ASSIGNMENTS = { 'wards:read': 'ALL', 'beds:mark_clean': 'ALL', 'staff:read_self': 'OWN' };

let db;
let env;
let confirmHost;

const quiet = () => { const lines = []; const log = line => lines.push(line); log.lines = lines; return log; };

// The database as it was before this upgrade.
async function seedBefore() {
    const oldRoles = matrix.roles.filter(key => key !== NEW_ROLE);
    const oldPermissions = matrix.permissions.filter(item => !NEW_PERMISSIONS.includes(item.key));

    await db.prisma.role.createMany({ data: oldRoles.map(key => ({ key, name: key.replace(/_/g, ' '), isSystem: true })) });
    await db.prisma.permission.createMany({ data: oldPermissions.map(item => ({ key: item.key, module: item.module, description: item.description })) });

    const roles = new Map((await db.prisma.role.findMany()).map(role => [role.key, role.id]));
    const permissions = new Map((await db.prisma.permission.findMany()).map(permission => [permission.key, permission.id]));
    const rows = [];

    for (const roleKey of oldRoles) {
        for (const [permissionKey, scope] of Object.entries(matrix.matrix[roleKey])) {
            if (permissions.has(permissionKey)) rows.push({ roleId: roles.get(roleKey), permissionId: permissions.get(permissionKey), scope });
        }
    }

    await db.prisma.rolePermission.createMany({ data: rows });
    await db.prisma.userAccount.create({ data: { email: 'someone@hospital.test', passwordHash: 'x', displayName: 'Someone', roleId: roles.get('NURSE') } });
}

async function snapshot() {
    const roles = await db.prisma.role.findMany({ orderBy: { key: 'asc' } });
    const permissions = await db.prisma.permission.findMany({ orderBy: { key: 'asc' } });
    const links = await db.prisma.rolePermission.findMany({ orderBy: [{ roleId: 'asc' }, { permissionId: 'asc' }] });
    const users = await db.prisma.userAccount.findMany({ orderBy: { email: 'asc' } });
    const audit = await db.prisma.auditLog.count();

    return { roles, permissions, links, users, audit };
}

test.beforeEach(async () => {
    db = await createTemporaryDatabase({ prefix: 'hms-upgrade-perm-' });
    confirmHost = path.basename(db.dir);
    env = { DATABASE_URL: db.url, NODE_ENV: 'test' };
    await seedBefore();
});

test.afterEach(async () => { if (db) await db.close(); });

test('the new option is recognised, and is off by default', () => {
    assert.equal(parseArgs([]).createMissingRoles, false);
    assert.equal(parseArgs(['--create-missing-roles']).createMissingRoles, true);
    assert.throws(() => parseArgs(['--create-roles']), /Unknown option/);
});

test('default behaviour: a missing role stops the script, with or without --apply, and nothing changes', async () => {
    const before = await snapshot();

    await assert.rejects(run(db.prisma, [], env, quiet()), /roles are missing from the database: HOUSEKEEPING.*--create-missing-roles/);
    await assert.rejects(run(db.prisma, ['--apply', '--confirm-host', confirmHost], env, quiet()), /roles are missing from the database: HOUSEKEEPING/);
    assert.deepEqual(await snapshot(), before);
});

test('dry run with the option shows the role, permissions and assignments it would create, and writes nothing', async () => {
    const before = await snapshot();
    const log = quiet();
    const result = await run(db.prisma, ['--create-missing-roles'], env, log);
    const text = log.lines.join('\n');

    assert.equal(result.applied, false);
    assert.match(text, /DRY RUN/);
    assert.match(text, /Database now : 9 roles, 74 permissions, 294 assignments, 1 user account/);
    assert.match(text, new RegExp(`Will ADD     : 1 role\\(s\\), 6 permission\\(s\\), ${NEW_PERMISSION_ASSIGNMENTS + 3} assignment\\(s\\)`));
    assert.match(text, /\+ role\s+HOUSEKEEPING \(Housekeeping\)\s+-- new, with 3 assignment\(s\)/);

    for (const key of NEW_PERMISSIONS) assert.match(text, new RegExp(`\\+ permission\\s+${key.replace(':', ':')}`));
    for (const [key, scope] of Object.entries(HOUSEKEEPING_ASSIGNMENTS)) assert.match(text, new RegExp(`\\+ assignment\\s+HOUSEKEEPING\\s+${key} \\(${scope}\\)`));

    assert.match(text, /Expected after apply: 10 roles, 80 permissions, 315 assignments, 1 user account\(s\) \(unchanged\)/);
    assert.deepEqual(await snapshot(), before, 'a dry run writes nothing');
});

test('apply with the option creates the Housekeeping role with exactly its permissions, in one step', async () => {
    const before = await snapshot();
    const result = await run(db.prisma, ['--apply', '--confirm-host', confirmHost, '--create-missing-roles'], env, quiet());

    assert.equal(result.applied, true);

    const after = await snapshot();

    assert.equal(after.roles.length, 10);
    assert.equal(after.permissions.length, 80);
    assert.equal(after.links.length, 315);

    // the new role, named and flagged like the seeded ones
    const housekeeping = after.roles.find(role => role.key === NEW_ROLE);

    assert.deepEqual([housekeeping.name, housekeeping.description, housekeeping.isSystem], ['Housekeeping', 'System role: HOUSEKEEPING', true]);

    // its assignments are exactly the matrix ones
    const names = new Map(after.permissions.map(permission => [permission.id, permission.key]));
    const granted = Object.fromEntries(after.links.filter(link => link.roleId === housekeeping.id).map(link => [names.get(link.permissionId), link.scope]));

    assert.deepEqual(granted, HOUSEKEEPING_ASSIGNMENTS);

    // the six new permissions went to the right existing roles with the right scope
    const roleKey = new Map(after.roles.map(role => [role.id, role.key]));
    const newOnes = after.links.filter(link => NEW_PERMISSIONS.includes(names.get(link.permissionId)) && roleKey.get(link.roleId) !== NEW_ROLE);

    assert.equal(newOnes.length, NEW_PERMISSION_ASSIGNMENTS);

    for (const link of newOnes) assert.equal(link.scope, matrix.matrix[roleKey.get(link.roleId)][names.get(link.permissionId)]);

    // everything that existed before is untouched: same rows, same ids, same scopes
    for (const role of before.roles) assert.deepEqual(after.roles.find(item => item.id === role.id), role);
    for (const permission of before.permissions) assert.deepEqual(after.permissions.find(item => item.id === permission.id), permission);
    for (const link of before.links) assert.deepEqual(after.links.find(item => item.roleId === link.roleId && item.permissionId === link.permissionId), link);
    assert.deepEqual(after.users, before.users, 'user accounts are not touched');

    // one audit entry says what was added
    assert.equal(after.audit, before.audit + 1);

    const entry = await db.prisma.auditLog.findFirst({ where: { action: 'permissions.upgrade' } });

    assert.match(entry.summary, /Added 1 role\(s\), 6 permission\(s\) and 21 assignment\(s\)/);
    assert.deepEqual(entry.after.rolesAdded, [NEW_ROLE]);

    // running it again finds nothing to do
    const again = await run(db.prisma, ['--apply', '--confirm-host', confirmHost, '--create-missing-roles'], env, quiet());

    assert.equal(again.applied, false);
    assert.deepEqual(await snapshot(), after);
});

test('a verification failure rolls back the role, the permissions and the assignments', async () => {
    const before = await snapshot();

    // The check that runs just before the commit sees a changed user count, as if something else had touched users.
    const sabotaged = new Proxy(db.prisma, {
        get(target, name) {
            if (name !== '$transaction') return target[name];

            return (callback, options) => target.$transaction(tx => callback(new Proxy(tx, {
                get(inner, property) { return property === 'userAccount' ? { count: async () => 999 } : inner[property]; }
            })), options);
        }
    });

    await assert.rejects(run(sabotaged, ['--apply', '--confirm-host', confirmHost, '--create-missing-roles'], env, quiet()), /Verification failed: user account count changed/);

    const after = await snapshot();

    assert.equal(after.roles.length, 9, 'the new role was not kept');
    assert.equal(after.permissions.length, 74, 'no permission was kept');
    assert.equal(after.links.length, 294, 'no assignment was kept');
    assert.deepEqual(after, before);
});

test('existing differences are reported and left alone; only roles the matrix defines are ever created', async () => {
    // a hospital that changed one scope, and has one extra grant the matrix does not list
    const nurse = await db.prisma.role.findUnique({ where: { key: 'NURSE' } });
    const wards = await db.prisma.permission.findUnique({ where: { key: 'wards:read' } });
    const extra = await db.prisma.permission.findUnique({ where: { key: 'billing:read' } });

    await db.prisma.rolePermission.update({ where: { roleId_permissionId: { roleId: nurse.id, permissionId: wards.id } }, data: { scope: 'ASSIGNED' } });
    await db.prisma.rolePermission.create({ data: { roleId: nurse.id, permissionId: extra.id, scope: 'ALL' } });

    const before = await snapshot();
    const log = quiet();

    await run(db.prisma, ['--apply', '--confirm-host', confirmHost, '--create-missing-roles'], env, log);

    const after = await snapshot();
    const text = log.lines.join('\n');

    assert.match(text, /scope differs, NOT changed: NURSE wards:read\s+database=ASSIGNED matrix=ALL/);
    assert.match(text, /extra, NOT removed: NURSE billing:read/);
    assert.equal((await db.prisma.rolePermission.findUnique({ where: { roleId_permissionId: { roleId: nurse.id, permissionId: wards.id } } })).scope, 'ASSIGNED');
    assert.equal(await db.prisma.rolePermission.count({ where: { roleId: nurse.id, permissionId: extra.id } }), 1);
    assert.deepEqual(after.roles.map(role => role.key).sort(), [...matrix.roles].sort(), 'exactly the roles of the matrix, no others');
    assert.deepEqual(after.users, before.users);
});

test('the safety checks of apply still hold with the new option', async () => {
    const before = await snapshot();

    await assert.rejects(run(db.prisma, ['--apply', '--create-missing-roles'], env, quiet()), /--confirm-host/);
    await assert.rejects(run(db.prisma, ['--apply', '--confirm-host', 'not-in-the-path', '--create-missing-roles'], env, quiet()), /--confirm-host/);
    await assert.rejects(run(db.prisma, ['--apply', '--confirm-host', confirmHost, '--create-missing-roles'], { ...env, NODE_ENV: 'production' }, quiet()), /NODE_ENV=production/);
    assert.deepEqual(await snapshot(), before);
});
