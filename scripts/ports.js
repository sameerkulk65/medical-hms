// Port helpers shared by start.js and stop.js (Node standard library only).
const net = require('node:net');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const isWin = process.platform === 'win32';

// A port counts as busy if anything accepts a connection on it. Trying to bind
// is not reliable on Windows: a second server can bind the same port without an
// error while the first one keeps answering the requests.
function isListening(port) {
    const attempt = host => new Promise(resolve => {
        const socket = net.connect({ port, host });

        socket.setTimeout(1000);
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.once('error', () => resolve(false));
    });

    return Promise.all([attempt('127.0.0.1'), attempt('::1')]).then(results => results.some(Boolean));
}

// Process ids that are listening on a port.
function pidsOnPort(port) {
    try {
        if (isWin) {
            const output = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });

            return [...new Set(
                output.split(/\r?\n/)
                    .filter(line => /LISTENING/.test(line) && new RegExp(`[:.]${port}\\s`).test(line))
                    .map(line => Number(line.trim().split(/\s+/).pop()))
                    .filter(Boolean)
            )];
        }

        return execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' })
            .split('\n').map(Number).filter(Boolean);
    } catch {
        return [];
    }
}

function getJson(port, path, timeoutMs = 2500) {
    return new Promise(resolve => {
        const request = http.get({ host: '127.0.0.1', port, path, timeout: timeoutMs }, response => {
            let body = '';

            response.on('data', chunk => { body += chunk; });
            response.on('end', () => {
                try { resolve({ status: response.statusCode, body: JSON.parse(body) }); }
                catch { resolve({ status: response.statusCode, body: null }); }
            });
        });

        request.on('timeout', () => { request.destroy(); resolve(null); });
        request.on('error', () => resolve(null));
    });
}

module.exports = { isListening, pidsOnPort, getJson, isWin };
