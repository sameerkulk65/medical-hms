const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { describeAgent, approximateIp } = require('../../utils/device');
const { hashRefreshToken } = require('./auth.service');

const COOKIE_NAME = 'medicare_refresh_token';

// "My sessions". A session is an open (not revoked, not expired) refresh token.
// Refresh rotates the token, so a session's row is replaced each time it renews:
// "last active" is when it last renewed (about every 15 minutes of use), not the
// exact last click. Every query below is limited to the caller's own user id, so
// another user's session id behaves exactly like an unknown id (404).
//
// The token itself is never selected or returned. The caller's own session is
// recognised by hashing the refresh cookie the browser sent.

const openWhere = userId => ({ userId, revokedAt: null, expiresAt: { gt: new Date() } });

async function currentSessionId(userId, req) {
    const token = req.cookies && req.cookies[COOKIE_NAME];

    if (!token) return null;

    const row = await prisma.refreshToken.findFirst({
        where: { userId, tokenHash: hashRefreshToken(token), revokedAt: null },
        select: { id: true }
    });

    return row ? row.id : null;
}

function present(row, currentId) {
    const agent = describeAgent(row.userAgent);

    return {
        id: row.id,
        device: agent.device,
        browser: agent.browser,
        label: agent.label,
        ipAddress: approximateIp(row.ipAddress),
        lastActiveAt: row.createdAt,
        expiresAt: row.expiresAt,
        current: row.id === currentId
    };
}

async function list(req) {
    const userId = req.user.id;
    const [rows, currentId] = await Promise.all([
        prisma.refreshToken.findMany({
            where: openWhere(userId),
            select: { id: true, userAgent: true, ipAddress: true, createdAt: true, expiresAt: true },
            orderBy: { createdAt: 'desc' },
            take: 100
        }),
        currentSessionId(userId, req)
    ]);

    return { sessions: rows.map(row => present(row, currentId)), currentKnown: Boolean(currentId) };
}

async function revokeOne(req, id) {
    const userId = req.user.id;
    const row = await prisma.refreshToken.findFirst({
        where: { id, ...openWhere(userId) },
        select: { id: true, userAgent: true }
    });

    if (!row) throw new HttpError(404, 'Session not found.');

    if (row.id === (await currentSessionId(userId, req))) {
        throw new HttpError(400, 'This is the session you are using now. Use Sign Out to end it.');
    }

    // Guarded update: only an open session of this user can be ended.
    const result = await prisma.refreshToken.updateMany({
        where: { id: row.id, userId, revokedAt: null },
        data: { revokedAt: new Date() }
    });

    if (result.count === 1) {
        await recordAudit({
            req,
            action: 'SESSION_REVOKED',
            entityType: 'RefreshToken',
            entityId: row.id,
            summary: `Session ended from the sessions screen (${describeAgent(row.userAgent).label})`
        });
    }

    return result.count;
}

async function revokeOthers(req) {
    const userId = req.user.id;
    const currentId = await currentSessionId(userId, req);

    // Without knowing which session is this one, "all others" could end it too.
    if (!currentId) {
        throw new HttpError(409, 'This browser session could not be identified. Sign out and sign in again, then retry.');
    }

    const result = await prisma.refreshToken.updateMany({
        where: { ...openWhere(userId), id: { not: currentId } },
        data: { revokedAt: new Date() }
    });

    if (result.count > 0) {
        await recordAudit({
            req,
            action: 'SESSIONS_REVOKED_OTHERS',
            entityType: 'UserAccount',
            entityId: userId,
            summary: `Signed out ${result.count} other session${result.count === 1 ? '' : 's'}`,
            after: { count: result.count }
        });
    }

    return result.count;
}

module.exports = { list, revokeOne, revokeOthers };
