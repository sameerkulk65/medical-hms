const prisma = require('../../config/database');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { deviceClass, emailTag } = require('../../utils/device');

const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;

const ACCESS_TOKEN_EXPIRY = '15m';
const REFRESH_TOKEN_DAYS = 7;

// A refresh token presented again within this window of being rotated is
// treated as a harmless double request. Later reuse is treated as theft.
const REFRESH_REUSE_GRACE_MS = 10 * 1000;

const userInclude = {
    role: {
        include: {
            permissions: {
                include: {
                    permission: true
                }
            }
        }
    },
    employee: true
};

const INVALID_CREDENTIALS_MESSAGE =
    'Invalid login credentials or account access is unavailable.';

function invalidCredentials() {
    return new HttpError(401, INVALID_CREDENTIALS_MESSAGE, {
        code: 'INVALID_CREDENTIALS'
    });
}

function invalidSession() {
    return new HttpError(401, 'Session expired. Please log in again.', {
        code: 'INVALID_SESSION'
    });
}

// Compared against when the email is unknown, so response time does not reveal
// whether an account exists.
let dummyHashPromise = null;

function getDummyHash() {
    if (!dummyHashPromise) {
        dummyHashPromise = bcrypt.hash(
            crypto.randomBytes(16).toString('hex'),
            12
        );
    }

    return dummyHashPromise;
}

function generateAccessToken(user, employeeStatus) {
    if (!process.env.JWT_ACCESS_SECRET) {
        throw new Error('JWT_ACCESS_SECRET is not configured.');
    }

    return jwt.sign(
        {
            tokenVersion: user.tokenVersion,
            employeeStatus
        },
        process.env.JWT_ACCESS_SECRET,
        {
            algorithm: 'HS256',
            subject: user.id,
            expiresIn: ACCESS_TOKEN_EXPIRY,
            issuer: 'medicare-hms-v2',
            audience: 'medicare-hms-client'
        }
    );
}

function generateRefreshToken() {
    return crypto.randomBytes(64).toString('hex');
}

function hashRefreshToken(token) {
    return crypto
        .createHash('sha256')
        .update(token)
        .digest('hex');
}

function getEmployeeStatus(user) {
    return user.employee ? user.employee.status : 'ACTIVE';
}

function checkEmploymentStatus(status) {
    return ['ACTIVE', 'ON_LEAVE'].includes(status);
}

function refreshExpiry() {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + REFRESH_TOKEN_DAYS);
    return expiresAt;
}

function toSessionUser(user, employeeStatus) {
    return {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role.key,
        employeeId: user.employeeId,
        employeeStatus,
        accessMode: employeeStatus === 'ON_LEAVE'
            ? 'READ_ONLY'
            : 'NORMAL',
        mustChangePassword: user.mustChangePassword,
        permissions: user.role.permissions.map(item => ({
            key: item.permission.key,
            scope: item.scope
        }))
    };
}

async function saveRefreshToken(userId, token, req, client = prisma) {
    await client.refreshToken.create({
        data: {
            userId,
            tokenHash: hashRefreshToken(token),
            expiresAt: refreshExpiry(),
            userAgent: req?.get('user-agent') || null,
            ipAddress: req?.ip || null
        }
    });
}

function auditActor(user) {
    return {
        id: user.id,
        displayName: user.displayName,
        role: user.role ? user.role.key : null
    };
}

// LOGIN
// The two sign-in pages. The Admin page accepts only administrator roles; the Staff page accepts everyone
// else. A wrong-page attempt gets the same answer as a wrong password, so it reveals nothing.
const ADMIN_PORTAL_ROLES = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'];

function portalAllows(portal, roleKey) {
    if (!portal) return true;

    const isAdmin = ADMIN_PORTAL_ROLES.includes(roleKey);

    return portal === 'admin' ? isAdmin : !isAdmin;
}

async function login(email, password, req, portal) {
    const user = await prisma.userAccount.findUnique({
        where: { email },
        include: userInclude
    });

    // Always run a password comparison (same cost for unknown emails).
    const hashToCompare = user ? user.passwordHash : await getDummyHash();
    const passwordMatches = await bcrypt.compare(password, hashToCompare);

    if (!user) {
        // Recorded so a deployment problem (wrong database, mistyped address) is
        // visible. Only a short tag of the address is kept, never the address.
        await recordAudit({
            req,
            action: 'LOGIN_FAILED_UNKNOWN',
            entityType: 'UserAccount',
            summary: `No account for address tag ${emailTag(email)} (from ${deviceClass(req)})`
        });

        throw invalidCredentials();
    }

    const now = new Date();
    const lockActive = Boolean(user.lockedUntil && user.lockedUntil > now);

    if (lockActive) {
        await recordAudit({
            req,
            actor: auditActor(user),
            action: 'LOGIN_BLOCKED_LOCKED',
            entityType: 'UserAccount',
            entityId: user.id,
            summary: 'Login attempt while the account is locked'
        });

        // Only someone who knows the password is told the account is locked.
        if (passwordMatches) {
            throw new HttpError(
                423,
                'Account temporarily locked. Please try again later.',
                { code: 'ACCOUNT_LOCKED' }
            );
        }

        throw invalidCredentials();
    }

    if (!passwordMatches) {
        // A lock that has expired starts a fresh count.
        const lockExpired = Boolean(user.lockedUntil);

        const updated = await prisma.userAccount.update({
            where: { id: user.id },
            data: lockExpired
                ? { failedLoginCount: 1, lockedUntil: null }
                : { failedLoginCount: { increment: 1 } },
            select: { failedLoginCount: true }
        });

        const locked = updated.failedLoginCount >= MAX_LOGIN_ATTEMPTS;

        if (locked) {
            await prisma.userAccount.update({
                where: { id: user.id },
                data: {
                    lockedUntil: new Date(
                        Date.now() + LOCK_DURATION_MINUTES * 60 * 1000
                    )
                }
            });
        }

        await recordAudit({
            req,
            actor: auditActor(user),
            action: locked ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
            entityType: 'UserAccount',
            entityId: user.id,
            summary: locked
                ? `Account locked after ${MAX_LOGIN_ATTEMPTS} failed attempts (from ${deviceClass(req)})`
                : `Incorrect password (from ${deviceClass(req)})`
        });

        throw invalidCredentials();
    }

    const employeeStatus = getEmployeeStatus(user);

    if (!user.isActive || !checkEmploymentStatus(employeeStatus)) {
        await recordAudit({
            req,
            actor: auditActor(user),
            action: 'LOGIN_DENIED',
            entityType: 'UserAccount',
            entityId: user.id,
            summary: user.isActive
                ? `Employment status ${employeeStatus} does not permit login`
                : 'Inactive account'
        });

        throw invalidCredentials();
    }

    if (!portalAllows(portal, user.role && user.role.key)) {
        await recordAudit({
            req,
            actor: auditActor(user),
            action: 'LOGIN_WRONG_PORTAL',
            entityType: 'UserAccount',
            entityId: user.id,
            summary: `Correct password used on the ${portal} sign-in page, which does not accept this role`
        });

        throw invalidCredentials();
    }

    // Reset failed attempts after successful login
    await prisma.userAccount.update({
        where: { id: user.id },
        data: {
            failedLoginCount: 0,
            lockedUntil: null,
            lastLoginAt: new Date()
        }
    });

    const accessToken = generateAccessToken(user, employeeStatus);
    const refreshToken = generateRefreshToken();

    await saveRefreshToken(user.id, refreshToken, req);

    await recordAudit({
        req,
        actor: auditActor(user),
        action: 'LOGIN',
        entityType: 'UserAccount',
        entityId: user.id,
        summary: 'Successful login'
    });

    return {
        accessToken,
        refreshToken,
        user: toSessionUser(user, employeeStatus)
    };
}

// REFRESH ACCESS TOKEN
async function refresh(refreshToken, req) {
    if (!refreshToken) {
        throw invalidSession();
    }

    const tokenHash = hashRefreshToken(refreshToken);

    const storedToken = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        include: {
            user: {
                include: userInclude
            }
        }
    });

    if (!storedToken) {
        throw invalidSession();
    }

    if (storedToken.revokedAt) {
        const age = Date.now() - storedToken.revokedAt.getTime();

        // A rotated token used again after the grace window: assume the
        // token was stolen and end every session of that user.
        if (age > REFRESH_REUSE_GRACE_MS) {
            await prisma.refreshToken.updateMany({
                where: { userId: storedToken.userId, revokedAt: null },
                data: { revokedAt: new Date() }
            });

            await recordAudit({
                req,
                actor: auditActor(storedToken.user),
                action: 'REFRESH_TOKEN_REUSE',
                entityType: 'UserAccount',
                entityId: storedToken.userId,
                summary: 'Revoked refresh token was presented again; all sessions ended'
            });
        }

        throw invalidSession();
    }

    if (storedToken.expiresAt <= new Date()) {
        throw invalidSession();
    }

    const user = storedToken.user;
    const employeeStatus = getEmployeeStatus(user);

    if (!user.isActive || !checkEmploymentStatus(employeeStatus)) {
        throw invalidSession();
    }

    const newRefreshToken = generateRefreshToken();

    // Rotate token atomically
    await prisma.$transaction(async (tx) => {
        const revoked = await tx.refreshToken.updateMany({
            where: {
                id: storedToken.id,
                revokedAt: null,
                expiresAt: { gt: new Date() }
            },
            data: {
                revokedAt: new Date()
            }
        });

        if (revoked.count !== 1) {
            throw invalidSession();
        }

        await saveRefreshToken(user.id, newRefreshToken, req, tx);
    }, {
        maxWait: 10000,
        timeout: 15000
    });

    return {
        accessToken: generateAccessToken(user, employeeStatus),
        refreshToken: newRefreshToken,
        user: toSessionUser(user, employeeStatus)
    };
}

// CHANGE PASSWORD
async function changePassword(userId, currentPassword, newPassword, req) {
    const user = await prisma.userAccount.findUnique({
        where: { id: userId },
        include: { role: true }
    });

    if (!user || !user.isActive) {
        throw new HttpError(403, 'Account is unavailable.');
    }

    const passwordMatches = await bcrypt.compare(
        currentPassword,
        user.passwordHash
    );

    if (!passwordMatches) {
        await recordAudit({
            req,
            actor: auditActor(user),
            action: 'PASSWORD_CHANGE_FAILED',
            entityType: 'UserAccount',
            entityId: user.id,
            summary: 'Incorrect current password'
        });

        throw new HttpError(400, 'Current password is incorrect.', {
            code: 'CURRENT_PASSWORD_INCORRECT'
        });
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 12);

    // Update password and revoke sessions atomically
    await prisma.$transaction(async (tx) => {
        await tx.userAccount.update({
            where: { id: userId },
            data: {
                passwordHash: newPasswordHash,
                mustChangePassword: false,
                tokenVersion: { increment: 1 },
                failedLoginCount: 0,
                lockedUntil: null
            }
        });

        await tx.refreshToken.updateMany({
            where: {
                userId,
                revokedAt: null
            },
            data: {
                revokedAt: new Date()
            }
        });
    }, {
        maxWait: 10000,
        timeout: 15000
    });

    await recordAudit({
        req,
        actor: auditActor(user),
        action: 'PASSWORD_CHANGED',
        entityType: 'UserAccount',
        entityId: user.id,
        summary: 'Password changed; all sessions revoked'
    });

    return {
        message: 'Password changed successfully. Please log in again.'
    };
}

// LOGOUT
async function logout(refreshToken) {
    if (!refreshToken) {
        return;
    }

    await prisma.refreshToken.updateMany({
        where: {
            tokenHash: hashRefreshToken(refreshToken),
            revokedAt: null
        },
        data: {
            revokedAt: new Date()
        }
    });
}

module.exports = {
    login,
    refresh,
    logout,
    changePassword,
    // used by the sessions module to recognise the caller's own session
    hashRefreshToken,
    // exported for tests
    REFRESH_REUSE_GRACE_MS
};
