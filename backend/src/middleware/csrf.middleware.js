const { getAllowedOrigins } = require('../config/env');

// Cookie-based endpoints (refresh, logout) must only be called from the
// application's own origins. Requests without an Origin header (non-browser
// clients) are not subject to CSRF and are allowed.
//
// A request is also accepted when its Origin is the very host it was sent to
// (the browser page and the API share one address, for example through a
// public development tunnel). That is the app talking to itself, not a
// cross-site request. A page on another site cannot forge this: it cannot set
// the Host header, and setting X-Forwarded-Host from another origin would
// require a CORS preflight that this server refuses.
function sameHost(origin, req) {
    let originHost;

    try {
        originHost = new URL(origin).host.toLowerCase();
    } catch {
        return false;
    }

    const candidates = [req.headers.host, req.headers['x-forwarded-host']]
        .filter(Boolean)
        .flatMap(value => String(value).split(','))
        .map(value => value.trim().toLowerCase());

    return candidates.includes(originHost);
}

function requireTrustedOrigin(req, res, next) {
    const origin = req.headers.origin;

    if (origin && !getAllowedOrigins().includes(origin) && !sameHost(origin, req)) {
        return res.status(403).json({
            success: false,
            message: 'Request origin is not allowed.'
        });
    }

    next();
}

module.exports = { requireTrustedOrigin };
