#!/usr/bin/env node
/*
 * Medicare HMS: safe permission upgrade (additive only).
 *
 * Brings an EXISTING database (9 roles, 74 permissions, 299 assignments) up to the new
 * permission matrix (77 permissions, 308 assignments) by ADDING what is missing.
 *
 * What it does:    adds missing permissions, adds missing role-permission assignments.
 * What it never does:
 *   - never deletes or recreates anything
 *   - never changes an existing assignment's scope (reports differences instead)
 *   - never removes assignments that are not in the matrix (reports them, keeps them)
 *   - never touches user_accounts, passwords, refresh tokens, employees or any other table
 *     (it only COUNTS user_accounts, before and after, to prove nothing changed)
 *
 * Default mode is a DRY RUN: it prints the plan and writes nothing.
 * To write:  node scripts/upgrade-permissions.js --apply --confirm-host <part of your Neon host name>
 *
 * Options
 *   --apply                 actually write (otherwise dry run)
 *   --confirm-host <text>   required with --apply; must appear in the database host name
 *   --matrix <path>         permission matrix JSON (default ../prisma/permissions.matrix.json)
 *   --sync-descriptions     also update the wording (description/module) of EXISTING permissions
 *
 * Run it from the backend folder, after "npx prisma generate".
 */
const path = require('path');

function parseArgs(argv) {
  const o = { apply: false, confirmHost: null, matrix: null, syncDescriptions: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a === '--sync-descriptions') o.syncDescriptions = true;
    else if (a === '--confirm-host') o.confirmHost = argv[++i];
    else if (a === '--matrix') o.matrix = argv[++i];
    else throw new Error(`Unknown option: ${a}`);
  }
  return o;
}

// Never print passwords: only host and database name are shown.
function describeDb(url) {
  try { const u = new URL(url); return { host: u.hostname, database: decodeURIComponent(u.pathname.replace(/^\//, '')) }; }
  catch { return { host: '(unreadable)', database: '(unreadable)' }; }
}

function loadMatrix(matrixPath) {
  const m = require(matrixPath);
  if (!m.roles || !m.permissions || !m.matrix) throw new Error('Matrix file is missing roles, permissions or matrix.');
  const keys = new Set(m.permissions.map((p) => p.key));
  for (const r of m.roles) for (const k of Object.keys(m.matrix[r] || {})) if (!keys.has(k)) throw new Error(`Matrix grants unknown permission ${k} to ${r}.`);
  return m;
}

// Compare the matrix with what the database holds. Reads only.
async function buildPlan(prisma, matrix) {
  const [roles, perms, links, users] = await Promise.all([prisma.role.findMany(), prisma.permission.findMany(), prisma.rolePermission.findMany(), prisma.userAccount.count()]);
  const roleByKey = new Map(roles.map((r) => [r.key, r])); const missingRoles = matrix.roles.filter((r) => !roleByKey.has(r));
  const permByKey = new Map(perms.map((p) => [p.key, p])); const permById = new Map(perms.map((p) => [p.id, p]));
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const have = new Map(links.map((l) => [`${l.roleId}|${l.permissionId}`, l]));
  const plan = { counts: { roles: roles.length, permissions: perms.length, assignments: links.length, users },
    missingRoles, addPermissions: [], addAssignments: [], scopeDiffers: [], extraAssignments: [], descriptionChanges: [] };
  for (const p of matrix.permissions) {
    const ex = permByKey.get(p.key);
    if (!ex) plan.addPermissions.push(p);
    else if (ex.description !== p.description || ex.module !== p.module) plan.descriptionChanges.push({ key: p.key, from: ex.description, to: p.description });
  }
  const wanted = new Set();
  for (const role of matrix.roles) for (const [key, scope] of Object.entries(matrix.matrix[role])) {
    const r = roleByKey.get(role), p = permByKey.get(key); wanted.add(`${role}|${key}`);
    if (!r) continue; // reported through missingRoles
    const cur = p ? have.get(`${r.id}|${p.id}`) : null;
    if (!cur) plan.addAssignments.push({ role, key, scope });
    else if (cur.scope !== scope) plan.scopeDiffers.push({ role, key, inDatabase: cur.scope, inMatrix: scope });
  }
  for (const l of links) { const r = roleById.get(l.roleId), p = permById.get(l.permissionId); if (r && p && !wanted.has(`${r.key}|${p.key}`)) plan.extraAssignments.push({ role: r.key, key: p.key, scope: l.scope }); }
  return plan;
}

function printPlan(plan, log) {
  const c = plan.counts;
  log(`Database now : ${c.roles} roles, ${c.permissions} permissions, ${c.assignments} assignments, ${c.users} user account(s)`);
  log(`Will ADD     : ${plan.addPermissions.length} permission(s), ${plan.addAssignments.length} assignment(s)`);
  for (const p of plan.addPermissions) log(`   + permission  ${p.key}`);
  for (const a of plan.addAssignments) log(`   + assignment  ${a.role.padEnd(15)} ${a.key} (${a.scope})`);
  log(`Kept as is   : ${plan.scopeDiffers.length} assignment(s) whose scope differs from the matrix, ${plan.extraAssignments.length} extra assignment(s) not in the matrix`);
  for (const d of plan.scopeDiffers) log(`   ! scope differs, NOT changed: ${d.role} ${d.key}  database=${d.inDatabase} matrix=${d.inMatrix}`);
  for (const x of plan.extraAssignments) log(`   ! extra, NOT removed: ${x.role} ${x.key} (${x.scope})`);
  if (plan.descriptionChanges.length) log(`Wording      : ${plan.descriptionChanges.length} existing permission(s) have different description text (unchanged unless --sync-descriptions)`);
  log(`Expected after apply: ${c.permissions + plan.addPermissions.length} permissions, ${c.assignments + plan.addAssignments.length} assignments, ${c.users} user account(s) (unchanged)`);
}

async function apply(prisma, matrix, plan, opts, log) {
  await prisma.$transaction(async (tx) => {
    if (plan.addPermissions.length)
      await tx.permission.createMany({ data: plan.addPermissions.map((p) => ({ key: p.key, module: p.module, description: p.description })), skipDuplicates: true });
    if (opts.syncDescriptions) for (const d of plan.descriptionChanges) { const p = matrix.permissions.find((x) => x.key === d.key); await tx.permission.update({ where: { key: d.key }, data: { description: p.description, module: p.module } }); }
    const roles = await tx.role.findMany(), perms = await tx.permission.findMany();
    const rid = new Map(roles.map((r) => [r.key, r.id])), pid = new Map(perms.map((p) => [p.key, p.id]));
    if (plan.addAssignments.length)
      await tx.rolePermission.createMany({ data: plan.addAssignments.map((a) => ({ roleId: rid.get(a.role), permissionId: pid.get(a.key), scope: a.scope })), skipDuplicates: true });
    // Prove the result before committing: anything wrong throws and everything rolls back.
    const after = await buildPlan(tx, matrix);
    if (after.addPermissions.length || after.addAssignments.length) throw new Error('Verification failed: some items are still missing after writing.');
    if (after.counts.users !== plan.counts.users) throw new Error('Verification failed: user account count changed.');
    if (after.counts.roles !== plan.counts.roles) throw new Error('Verification failed: role count changed.');
    await tx.auditLog.create({ data: { actorName: 'system: upgrade-permissions script', action: 'permissions.upgrade', entityType: 'Permission', summary: `Added ${plan.addPermissions.length} permission(s) and ${plan.addAssignments.length} assignment(s). Nothing deleted or changed.`, after: { permissionsAdded: plan.addPermissions.map((p) => p.key), assignmentsAdded: plan.addAssignments.length } } });
    }, { maxWait: 10000, timeout: 30000 });
  const final = await buildPlan(prisma, matrix);
  log(`DONE. Database now: ${final.counts.roles} roles, ${final.counts.permissions} permissions, ${final.counts.assignments} assignments, ${final.counts.users} user account(s).`);
  return final;
}

async function run(prisma, argv, env, log = console.log) {
  const opts = parseArgs(argv);
  const matrix = loadMatrix(opts.matrix ? path.resolve(opts.matrix) : path.join(__dirname, '..', 'prisma', 'permissions.matrix.json'));
  const db = describeDb(env.DIRECT_URL || env.DATABASE_URL || '');
  log(`Medicare HMS permission upgrade. Database host: ${db.host}   database: ${db.database}`);
  log(opts.apply ? 'MODE: APPLY (will write, in one transaction)' : 'MODE: DRY RUN (nothing will be written)');
  const plan = await buildPlan(prisma, matrix);
  if (plan.missingRoles.length) throw new Error(`These roles are missing from the database: ${plan.missingRoles.join(', ')}. Stopping without changes (this script does not create roles).`);
  printPlan(plan, log);
  if (!opts.apply) { log('\nDry run finished. Nothing was changed. To apply: add  --apply --confirm-host <part of the host name above>'); return { plan, applied: false }; }
  if (env.NODE_ENV === 'production') throw new Error('Refusing to run with NODE_ENV=production.');
  if (!opts.confirmHost || opts.confirmHost.length < 6 || !db.host.includes(opts.confirmHost)) throw new Error(`--confirm-host must be at least 6 characters and appear in the host name shown above (${db.host}).`);
  if (!plan.addPermissions.length && !plan.addAssignments.length && !(opts.syncDescriptions && plan.descriptionChanges.length)) { log('\nNothing to add. Database already matches the matrix.'); return { plan, applied: false }; }
  const final = await apply(prisma, matrix, plan, opts, log);
  return { plan, applied: true, final };
}

module.exports = { run, buildPlan, parseArgs, describeDb, loadMatrix };

if (require.main === module) {
  (async () => {
    try { require('dotenv').config(); } catch { /* dotenv is optional: variables may already be set */ }
    const { PrismaClient } = require('@prisma/client'); const prisma = new PrismaClient();
    try { await run(prisma, process.argv.slice(2), process.env); }
    catch (e) { console.error('\nSTOPPED: ' + e.message + '\nNo changes were made by this step.'); process.exitCode = 1; }
    finally { await prisma.$disconnect(); }
  })();
}
