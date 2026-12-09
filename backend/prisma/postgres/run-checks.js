#!/usr/bin/env node
/*
 * Runs one of the READ-ONLY check files (sql/preflight_readonly.sql or sql/postcheck_readonly.sql)
 * against the database in backend\.env and prints a table.
 *
 * Safety: (1) the file is refused if it contains anything other than SELECT;
 *         (2) it runs inside a transaction that PostgreSQL itself marks READ ONLY,
 *             so even a mistake could not change data.
 * Exit code 1 if any line says REVIEW.
 *
 * Usage (from the backend folder):  node scripts\run-checks.js sql\preflight_readonly.sql
 */
const fs = require('fs'); const path = require('path');
const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|vacuum|copy|call|do|set|reset|begin|commit)\b/i;

function assertReadOnly(sql) {
  const code = sql.replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''"); // ignore comments and text inside quotes
  const bad = code.match(FORBIDDEN); if (bad) throw new Error(`Refusing to run: the file contains "${bad[0]}". Only SELECT is allowed.`);
  if (!/^\s*(select|with)\b/i.test(code)) throw new Error('Refusing to run: the file must start with SELECT.');
}
async function runChecks(prisma, file, log = console.log) {
  const sql = fs.readFileSync(path.resolve(file), 'utf8'); assertReadOnly(sql);
  const [, rows] = await prisma.$transaction([prisma.$executeRawUnsafe('SET TRANSACTION READ ONLY'), prisma.$queryRawUnsafe(sql)]);
  const w = Math.max(...rows.map((r) => String(r.check).length));
  for (const r of rows) log(`${String(r.verdict).padEnd(7)} ${String(r.check).padEnd(w)}   found: ${r.found}${r.expected === 'info' ? '' : '   expected: ' + r.expected}`);
  const review = rows.filter((r) => r.verdict === 'REVIEW').length;
  log(`\n${rows.length} checks, ${rows.filter((r) => r.verdict === 'OK').length} OK, ${rows.filter((r) => r.verdict === 'INFO').length} info, ${review} to review.`);
  log(review ? 'RESULT: REVIEW NEEDED. Do not continue. Copy the lines above that start with REVIEW.' : 'RESULT: all clear.');
  return { rows, review };
}
module.exports = { runChecks, assertReadOnly };
if (require.main === module) {
  (async () => {
    if (!process.argv[2]) { console.error('Usage: node scripts\\run-checks.js <sql file>'); process.exit(2); }
    try { require('dotenv').config(); } catch { /* optional */ }
    const { PrismaClient } = require('@prisma/client'); const prisma = new PrismaClient();
    try { const { review } = await runChecks(prisma, process.argv[2]); process.exitCode = review ? 1 : 0; }
    catch (e) { console.error('\nSTOPPED: ' + e.message); process.exitCode = 2; }
    finally { await prisma.$disconnect(); }
  })();
}
