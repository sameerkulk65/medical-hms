// Starts the backend (port 5000) and the frontend (port 5173) together.
// No dependencies: uses only Node's standard library.
//   npm start            development mode (nodemon + Vite dev server)
//   npm run start:prod   builds the frontend, then serves it with Vite preview
//   npm run stop         ends an old copy that is still holding the ports
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { isListening, pidsOnPort, getJson } = require('./ports');

const root = path.resolve(__dirname, '..');
const backendDir = path.join(root, 'backend');
const frontendDir = path.join(root, 'frontend', 'frontend');
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const prod = process.argv.includes('--prod');

// Route groups the backend must report on /api/health. If a backend answers on
// port 5000 without them, it is an older process, not the one started here.
const REQUIRED_MODULES = ['auth', 'patients', 'dashboard', 'staff', 'appointments', 'pharmacy', 'lab', 'billing', 'documents', 'admissions', 'insurance', 'audit', 'emr'];

function fail(message) {
    console.error(`\n[start] ${message}\n`);
    process.exit(1);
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

async function describeBusyPort(port, label) {
    const pids = pidsOnPort(port);
    let detail = '';

    if (port === 5000) {
        const health = await getJson(5000, '/api/health');
        const modules = health && health.body && health.body.modules;

        if (health && health.body && health.body.success) {
            const missing = REQUIRED_MODULES.filter(item => !(modules || []).includes(item));

            detail = modules
                ? missing.length ? ` It is a Medicare backend that is missing: ${missing.join(', ')}.` : ' It is a Medicare backend that is already running.'
                : ' It is an OLD Medicare backend (it does not report its modules), so pages such as Pharmacy, Laboratory and Billing would show "API endpoint not found".';
        }
    }

    return `${label} port ${port} is already in use${pids.length ? ` by process ${pids.join(', ')}` : ''}.${detail}`;
}

// Wait for the backend we just started and make sure it is the one answering.
async function verifyBackend() {
    const deadline = Date.now() + 90000;

    while (Date.now() < deadline && !stopping) {
        const health = await getJson(5000, '/api/health');

        if (health && health.body && health.body.success) {
            const modules = health.body.modules || [];
            const missing = REQUIRED_MODULES.filter(item => !modules.includes(item));

            if (missing.length === 0) {
                console.log(`\n[start] Backend is up with all modules: ${modules.join(', ')}`);
            } else {
                console.error(`\n[start] WARNING: the backend answering on port 5000 is missing: ${missing.join(', ')}.`);
                console.error('[start] It is probably an old process. Close it with:  npm run stop   then start again.\n');
            }

            return;
        }

        await new Promise(resolve => setTimeout(resolve, 1500));
    }

    console.error('\n[start] The backend did not answer on http://localhost:5000/api/health within 90 seconds. Check the [backend] lines above.\n');
}

function banner() {
    console.log('\n  Medicare HMS V2');
    console.log('  Open:    http://localhost:5173');
    console.log('  API:     http://localhost:5000/api/health');
    console.log('  Stop:    Ctrl+C\n');
}

(async () => {
    if (!fs.existsSync(path.join(backendDir, '.env'))) {
        fail('backend/.env is missing. Copy backend/.env.example to backend/.env and fill in the values.');
    }

    if (!fs.existsSync(path.join(backendDir, 'node_modules')) || !fs.existsSync(path.join(frontendDir, 'node_modules'))) {
        fail('Dependencies are not installed. Run:  npm run setup');
    }

    const problems = [];

    if (await isListening(5000)) problems.push(await describeBusyPort(5000, 'Backend'));
    if (await isListening(5173)) problems.push(await describeBusyPort(5173, 'Frontend'));

    if (problems.length) {
        fail(`${problems.join('\n[start] ')}\n[start] Close the other terminal that runs the app, or run:  npm run stop`);
    }

    if (prod) {
        console.log('[start] building the frontend...');

        const build = spawn(npm, ['run', 'build'], { cwd: frontendDir, shell: isWin, stdio: 'inherit' });

        build.on('exit', code => {
            if (code !== 0) fail('Frontend build failed.');

            children.push(run('backend', backendDir, ['start'], 36));
            children.push(run('frontend', frontendDir, ['run', 'preview'], 35));
            banner();
            verifyBackend();
        });

        return;
    }

    children.push(run('backend', backendDir, ['run', 'dev'], 36));
    children.push(run('frontend', frontendDir, ['run', 'dev'], 35));
    banner();
    verifyBackend();
})();
