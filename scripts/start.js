// Starts the backend (port 5000) and the frontend (port 5173) together.
// No dependencies: uses only Node's standard library.
//   npm start        development mode (nodemon + Vite dev server)
//   npm run start:prod   builds the frontend, then serves it with Vite preview
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const backendDir = path.join(root, 'backend');
const frontendDir = path.join(root, 'frontend', 'frontend');
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const prod = process.argv.includes('--prod');

function fail(message) {
    console.error(`\n[start] ${message}\n`);
    process.exit(1);
}

function portInUse(port) {
    return new Promise(resolve => {
        const probe = net.createServer();
        probe.once('error', () => resolve(true));
        probe.once('listening', () => probe.close(() => resolve(false)));
        probe.listen(port, '0.0.0.0');
    });
}

function run(name, cwd, args, color) {
    const child = spawn(npm, args, { cwd, shell: isWin, env: process.env });
    const tag = `\x1b[${color}m[${name}]\x1b[0m`;
    const pipe = stream => stream.on('data', chunk => {
        String(chunk).split(/\r?\n/).filter(Boolean).forEach(line => console.log(`${tag} ${line}`));
    });
    pipe(child.stdout);
    pipe(child.stderr);
    child.on('exit', code => {
        console.log(`${tag} exited with code ${code}`);
        shutdown(code || 0);
    });
    return child;
}

const children = [];
let stopping = false;

function shutdown(code) {
    if (stopping) return;
    stopping = true;
    children.forEach(child => {
        try {
            if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
            else child.kill('SIGTERM');
        } catch { /* already gone */ }
    });
    setTimeout(() => process.exit(code), 500);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

(async () => {
    if (!fs.existsSync(path.join(backendDir, '.env'))) {
        fail('backend/.env is missing. Copy backend/.env.example to backend/.env and fill in the values.');
    }
    if (!fs.existsSync(path.join(backendDir, 'node_modules')) || !fs.existsSync(path.join(frontendDir, 'node_modules'))) {
        fail('Dependencies are not installed. Run:  npm run setup');
    }

    const busy = [];
    if (await portInUse(5000)) busy.push('5000 (backend)');
    if (await portInUse(5173)) busy.push('5173 (frontend)');
    if (busy.length) {
        fail(`Port ${busy.join(' and ')} is already in use. Close the other terminal or process that is running the app, then run npm start again.`);
    }

    if (prod) {
        console.log('[start] building the frontend...');
        const build = spawn(npm, ['run', 'build'], { cwd: frontendDir, shell: isWin, stdio: 'inherit' });
        build.on('exit', code => {
            if (code !== 0) fail('Frontend build failed.');
            children.push(run('backend', backendDir, ['start'], 36));
            children.push(run('frontend', frontendDir, ['run', 'preview'], 35));
            banner();
        });
        return;
    }

    children.push(run('backend', backendDir, ['run', 'dev'], 36));
    children.push(run('frontend', frontendDir, ['run', 'dev'], 35));
    banner();
})();

function banner() {
    console.log('\n  Medicare HMS V2');
    console.log('  Open:    http://localhost:5173');
    console.log('  API:     http://localhost:5000/api/health');
    console.log('  Stop:    Ctrl+C\n');
}
