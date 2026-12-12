const sqlite = require('./sqlite');

// Environment helpers. Values are never printed, only variable names.

// Origins used when CORS_ORIGINS is not set (keeps the previous behaviour).
const DEFAULT_ORIGINS = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
    'https://q9h0zz36-5173.inc1.devtunnels.ms',
    'https://q9h0zz36-5174.inc1.devtunnels.ms'
];

const isProduction = () => process.env.NODE_ENV === 'production';

function getAllowedOrigins() {
    const raw = process.env.CORS_ORIGINS;

    if (raw && raw.trim()) {
        return raw.split(',').map(item => item.trim().replace(/\/+$/, '')).filter(Boolean);
    }

    return DEFAULT_ORIGINS;
}

// TRUST_PROXY: number of reverse-proxy hops (e.g. 1). Unset = do not trust.
function getTrustProxy() {
    const raw = process.env.TRUST_PROXY;

    if (!raw || !raw.trim()) return false;

    const hops = Number(raw);

    return Number.isInteger(hops) && hops >= 0 ? hops : false;
}

// Refresh-token cookie attributes.
//   COOKIE_SAMESITE  lax (default) | strict | none
//   COOKIE_SECURE    true | false (default: true in production)
// 'lax' is right when the page and the API share one address (the usual setup).
// 'none' is needed only when the frontend and the API are on different sites; it
// always implies Secure, which browsers require.
function getCookieOptions() {
    const requested = String(process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
    const sameSite = ['lax', 'strict', 'none'].includes(requested) ? requested : 'lax';
    const secureSetting = String(process.env.COOKIE_SECURE || '').toLowerCase();
    const secure = sameSite === 'none' ? true : secureSetting ? secureSetting === 'true' : isProduction();

    return { httpOnly: true, secure, sameSite, path: '/api/auth' };
}

// Public self-registration creates a restricted account with no permissions.
// Set PUBLIC_REGISTRATION=off to switch the page and endpoint off.
function publicRegistrationEnabled() {
    return !['off', 'false', '0', 'no'].includes(String(process.env.PUBLIC_REGISTRATION || 'on').toLowerCase());
}

// Password reset emails. Nothing is sent unless every required value is present.
function getMailConfig() {
    const port = Number(process.env.SMTP_PORT || 587);

    return {
        host: (process.env.SMTP_HOST || '').trim(),
        port: Number.isInteger(port) ? port : 587,
        secure: String(process.env.SMTP_SECURE || (port === 465 ? 'true' : 'false')).toLowerCase() === 'true',
        user: process.env.SMTP_USER || '',
        pass: process.env.SMTP_PASS || '',
        from: (process.env.MAIL_FROM || '').trim(),
        publicUrl: (process.env.APP_PUBLIC_URL || '').trim().replace(/[#/\s]+$/, '')
    };
}

function missingMailSettings() {
    const mail = getMailConfig();
    const missing = [];

    if (!mail.host) missing.push('SMTP_HOST');
    if (!mail.from) missing.push('MAIL_FROM');
    if (!mail.publicUrl) missing.push('APP_PUBLIC_URL');
    if (mail.user && !mail.pass) missing.push('SMTP_PASS');

    return missing;
}

const isMailConfigured = () => missingMailSettings().length === 0;

// A short, non-reversible tag of which database file this process uses. Lets you compare local and deployed
// environments without revealing the path: equal tags mean the same database file.
function databaseFingerprint() {
    return sqlite.databaseTag(process.env.DATABASE_URL || '');
}

// Throws when a required variable is missing. Returns warning strings.
function validateEnv() {
    const required = ['DATABASE_URL', 'JWT_ACCESS_SECRET'];
    const missing = required.filter(name => !process.env[name]);

    if (missing.length) {
        throw new Error(
            `Missing required environment variables: ${missing.join(', ')}`
        );
    }

    // This version of the application stores everything in a local SQLite file. A PostgreSQL address left over
    // from the earlier setup must stop the server here, before anything tries to use it.
    if (!sqlite.isSqliteUrl(process.env.DATABASE_URL)) {
        throw new Error(
            'DATABASE_URL must be a SQLite file address such as file:C:/ProgramData/MedicareHMS/dev.db. ' +
            'This version does not use PostgreSQL or Neon (the Neon settings are kept in backend/.env.neon).'
        );
    }

    const warnings = [];
    const databaseFile = sqlite.resolveDatabasePath(process.env.DATABASE_URL);

    if (sqlite.isInSyncedFolder(databaseFile)) {
        warnings.push(
            'The database file is inside a synced folder (OneDrive, Dropbox or similar). Sync can lock or corrupt a live ' +
            'database file. Move it outside, for example to C:/ProgramData/MedicareHMS/dev.db, and update DATABASE_URL.'
        );
    }

    if (process.env.JWT_ACCESS_SECRET.length < 32) {
        warnings.push(
            'JWT_ACCESS_SECRET is shorter than 32 characters. Use a long random value.'
        );
    }

    if (!process.env.CORS_ORIGINS) {
        warnings.push(
            isProduction()
                ? 'CORS_ORIGINS is not set. Browsers on your public address may be blocked: set it to the frontend address, for example https://app.example.com.'
                : 'CORS_ORIGINS is not set. Falling back to the built-in development origin list.'
        );
    }

    if (isProduction() && !process.env.TRUST_PROXY) {
        warnings.push(
            'TRUST_PROXY is not set. Behind a hosting proxy every visitor shares one IP address for rate limits and audit logs. Set TRUST_PROXY=1 when exactly one proxy sits in front.'
        );
    }

    if (process.env.COOKIE_SAMESITE && String(process.env.COOKIE_SAMESITE).toLowerCase() === 'none' && !process.env.CORS_ORIGINS) {
        warnings.push('COOKIE_SAMESITE=none needs CORS_ORIGINS to name the frontend address.');
    }

    if (!process.env.JWT_REFRESH_SECRET) {
        warnings.push('JWT_REFRESH_SECRET is not set (kept for completeness; refresh tokens are random values stored hashed).');
    }

    const mailMissing = missingMailSettings();

    if (mailMissing.length) {
        warnings.push(
            `Password reset emails are OFF: set ${mailMissing.join(', ')} (and SMTP_USER / SMTP_PASS if your provider needs a login) to enable them.`
        );
    }

    return warnings;
}

module.exports = {
    DEFAULT_ORIGINS,
    getAllowedOrigins,
    getTrustProxy,
    getCookieOptions,
    publicRegistrationEnabled,
    getMailConfig,
    missingMailSettings,
    isMailConfigured,
    databaseFingerprint,
    validateEnv
};
