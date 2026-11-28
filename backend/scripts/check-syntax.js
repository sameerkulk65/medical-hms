#!/usr/bin/env node
// Syntax-checks every backend .js file with `node --check`. Runs no application
// code and never touches the database or .env.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const folders = ['src', 'test', 'scripts', 'prisma/seed'];

function collect(dir, out = []) {
    if (!fs.existsSync(dir)) return out;

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) collect(full, out);
        else if (entry.name.endsWith('.js')) out.push(full);
    }

    return out;
}

const files = folders.flatMap(folder => collect(path.join(root, folder)));
let failed = 0;

for (const file of files) {
    const result = spawnSync(process.execPath, ['--check', file], {
        encoding: 'utf8'
    });

    if (result.status !== 0) {
        failed++;
        console.error(`FAIL ${path.relative(root, file)}\n${result.stderr}`);
    }
}

console.log(`${files.length} files checked, ${failed} failed.`);
process.exitCode = failed ? 1 : 0;
