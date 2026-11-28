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

function getAllowedOrigins() {
    const raw = process.env.CORS_ORIGINS;

    if (raw && raw.trim()) {
        return raw.split(',').map(item => item.trim()).filter(Boolean);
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

// Throws when a required variable is missing. Returns warning strings.
function validateEnv() {
    const required = ['DATABASE_URL', 'JWT_ACCESS_SECRET'];
    const missing = required.filter(name => !process.env[name]);

    if (missing.length) {
        throw new Error(
            `Missing required environment variables: ${missing.join(', ')}`
        );
    }

    const warnings = [];

    if (process.env.JWT_ACCESS_SECRET.length < 32) {
        warnings.push(
            'JWT_ACCESS_SECRET is shorter than 32 characters. Use a long random value.'
        );
    }

    if (!process.env.CORS_ORIGINS) {
        warnings.push(
            'CORS_ORIGINS is not set. Falling back to the built-in development origin list.'
        );
    }

    return warnings;
}

module.exports = {
    DEFAULT_ORIGINS,
    getAllowedOrigins,
    getTrustProxy,
    validateEnv
};
