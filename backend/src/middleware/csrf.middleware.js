const { getAllowedOrigins } = require('../config/env');

// Cookie-based endpoints (refresh, logout) must only be called from the
// application's own origins. Requests without an Origin header (non-browser
// clients) are not subject to CSRF and are allowed.
function requireTrustedOrigin(req, res, next) {
    const origin = req.headers.origin;

    if (origin && !getAllowedOrigins().includes(origin)) {
        return res.status(403).json({
            success: false,
            message: 'Request origin is not allowed.'
        });
    }

    next();
}

module.exports = { requireTrustedOrigin };
