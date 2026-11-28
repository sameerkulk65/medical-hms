// npm run stop: ends whatever is listening on the application ports (5000 backend,
// 5173 frontend). Run it yourself when an old copy of the app is still running.
const { spawnSync } = require('node:child_process');
const { pidsOnPort, isWin } = require('./ports');

const PORTS = [5000, 5173];
let stopped = 0;

for (const port of PORTS) {
    const pids = pidsOnPort(port).filter(pid => pid !== process.pid);

    if (pids.length === 0) {
        console.log(`Port ${port}: nothing is listening.`);
        continue;
    }

    for (const pid of pids) {
        const result = isWin
            ? spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' })
            : spawnSync('kill', ['-TERM', String(pid)], { encoding: 'utf8' });

        console.log(`Port ${port}: process ${pid} ${result.status === 0 ? 'stopped' : `could not be stopped (${(result.stderr || '').trim()})`}.`);
        if (result.status === 0) stopped += 1;
    }
}

console.log(stopped ? '\nNow run: npm start' : '\nNothing needed stopping.');
