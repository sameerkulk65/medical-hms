// npm run check:deploy -- https://your-public-address [--frontend https://where-the-page-is-hosted]
//
// Read-only checks of a deployed Medicare HMS. It never signs in and never sends a
// password. It reports what the running server says about itself, and whether the
// browser-facing parts (API routing, CORS, cookies) line up. Nothing secret is printed.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const base = (args.find(item => /^https?:\/\//i.test(item)) || '').replace(/\/+$/, '');
const frontendFlag = args.indexOf('--frontend');
const frontend = (frontendFlag >= 0 ? args[frontendFlag + 1] : base || '').replace(/\/+$/, '');

if (!base) {
    console.error('Usage: npm run check:deploy -- https://your-public-address [--frontend https://page-address]');
    process.exit(1);
}

const results = [];
const note = (level, text) => { results.push([level, text]); console.log(`${{ ok: '  ok   ', warn: '  WARN ', fail: '  FAIL ', info: '       ' }[level]}${text}`); };

async function request(url, options = {}) {
    try {
        const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), ...options });
        const text = await response.text();
        let json = null;

        try { json = JSON.parse(text); } catch { /* not JSON */ }

        return { response, text, json };
    } catch (error) {
        return { error: error.cause && error.cause.code ? error.cause.code : error.message };
    }
}

// Same short, non-reversible tag the server publishes (host without -pooler, plus database name).
function localDatabaseTag() {
    try {
        const envFile = path.join(__dirname, '..', 'backend', '.env');
        const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find(item => item.startsWith('DATABASE_URL='));
        const url = new URL(line.slice('DATABASE_URL='.length).trim().replace(/^["']|["']$/g, ''));

        return crypto.createHash('sha256').update(`${url.hostname.replace('-pooler', '')}/${url.pathname}`).digest('hex').slice(0, 8);
    } catch {
        return null;
    }
}

(async () => {
    console.log(`\nChecking ${base}\n`);

    // 1. Is the API reachable here, and is it the Medicare backend?
    const health = await request(`${base}/api/health`);

    if (health.error) {
        note('fail', `Cannot connect (${health.error}). The address is wrong, the server is down, or the certificate is invalid.`);
        return finish();
    }

    const type = health.response.headers.get('content-type') || '';

    if (!health.json || !health.json.modules) {
        if (/html/i.test(type)) note('fail', '/api/health returns a web page. The host serves the frontend but does not forward /api to the backend. Either deploy the backend behind the same address, or build the frontend with VITE_API_URL set to the backend address.');
        else note('fail', `/api/health did not answer like the Medicare backend (HTTP ${health.response.status}${health.json && health.json.message ? `: ${health.json.message}` : ''}).`);

        return finish();
    }

    const info = health.json;

    note('ok', `Backend is running (started ${info.startedAt}, ${info.environment}).`);
    note(info.modules.length >= 11 ? 'ok' : 'warn', `Modules mounted: ${info.modules.join(', ')}${info.modules.length >= 11 ? '' : '. Some are missing, so an old version of the backend is deployed.'}`);

    // 2. Same database as your local one?
    const config = info.config || {};
    const local = localDatabaseTag();

    if (config.databaseTag && local) {
        note(config.databaseTag === local ? 'ok' : 'fail', config.databaseTag === local
            ? `The server uses the SAME database as backend/.env here (tag ${local}).`
            : `The server uses a DIFFERENT database from backend/.env here (server ${config.databaseTag}, local ${local}). Accounts created locally do not exist there: sign-in will say "Invalid login credentials" for every address. Point DATABASE_URL/DIRECT_URL on the server at the same Neon database, or create the administrator in that database.`);
    } else if (config.databaseTag) {
        note('info', `Database tag on the server: ${config.databaseTag} (compare it with the same check run on another environment).`);
    }

    const deep = await request(`${base}/api/health?deep=1`);

    if (deep.json && deep.json.database) {
        note(deep.json.database.reachable ? 'ok' : 'fail', deep.json.database.reachable ? 'The server can reach its database.' : `The server cannot reach its database (${deep.json.database.reason}). Check DATABASE_URL on the server.`);
    }

    // 3. CORS and the origin check for the page that will call this API
    const origin = frontend ? new URL(frontend).origin : new URL(base).origin;
    const sameOrigin = origin === new URL(base).origin;
    const preflight = await request(`${base}/api/auth/login`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    const allowed = preflight.response && preflight.response.headers.get('access-control-allow-origin');

    if (sameOrigin) note('info', 'The page and the API share one address, so CORS is not involved.');
    else note(allowed === origin ? 'ok' : 'fail', allowed === origin ? `CORS allows the page address ${origin}.` : `CORS does NOT allow ${origin}. Set CORS_ORIGINS on the server to include exactly ${origin}.`);

    const refresh = await request(`${base}/api/auth/refresh`, { method: 'POST', headers: { Origin: origin } });

    if (refresh.response) {
        note(refresh.response.status === 401 ? 'ok' : 'fail', refresh.response.status === 401
            ? 'Session restore and logout accept requests from the page address.'
            : `Session restore was refused (HTTP ${refresh.response.status}). ${refresh.response.status === 403 ? `Add ${origin} to CORS_ORIGINS.` : ''}`);
    }

    // 4. Cookies, proxy, features
    const cookie = config.cookie || {};

    if (cookie.sameSite === 'none' && !cookie.secure) note('fail', 'Cookies are SameSite=None without Secure, which browsers reject. Use HTTPS and COOKIE_SECURE=true.');
    else if (!sameOrigin && cookie.sameSite !== 'none') note('fail', `The page (${origin}) and the API (${new URL(base).origin}) are different sites, so the refresh cookie (SameSite=${cookie.sameSite}) will not be sent: sessions will not survive a reload. Set COOKIE_SAMESITE=none (with HTTPS).`);
    else note('ok', `Refresh cookie: SameSite=${cookie.sameSite}, Secure=${cookie.secure}.`);

    if (base.startsWith('https://') && cookie.secure === false) note('warn', 'The site uses HTTPS but cookies are not marked Secure. Set COOKIE_SECURE=true (or NODE_ENV=production).');
    if (config.trustProxy === false) note('warn', 'TRUST_PROXY is not set. Behind a hosting proxy all visitors share one IP address, so rate limits and the audit log cannot tell them apart. Set TRUST_PROXY=1 if exactly one proxy is in front.');
    if (!config.corsConfigured && !sameOrigin) note('warn', 'CORS_ORIGINS is not set on the server.');

    note(config.registrationEnabled ? 'info' : 'info', `Self-registration is ${config.registrationEnabled ? 'on' : 'off'}.`);
    note(config.passwordResetEmailConfigured ? 'ok' : 'warn', config.passwordResetEmailConfigured
        ? 'Password reset email is configured.'
        : 'Password reset email is NOT configured (set SMTP_HOST, MAIL_FROM, APP_PUBLIC_URL and, if needed, SMTP_USER / SMTP_PASS). "Forgot password" will say so instead of pretending.');

    // 5. Is the page itself served here?
    const page = await request(`${base}/`);

    if (page.response) {
        const html = /html/i.test(page.response.headers.get('content-type') || '');

        note('info', html ? 'The address also serves a web page (frontend).' : 'The address serves no web page (API only).');
    }

    return finish();
})();

function finish() {
    const fails = results.filter(item => item[0] === 'fail').length;
    const warns = results.filter(item => item[0] === 'warn').length;

    console.log(`\n${fails ? `${fails} problem(s) found` : 'No blocking problems found'}${warns ? `, ${warns} warning(s)` : ''}.\n`);
    process.exitCode = fails ? 1 : 0;
}
