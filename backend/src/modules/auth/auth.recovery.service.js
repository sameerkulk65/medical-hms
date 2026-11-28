const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const prisma = require('../../config/database');
const mailer = require('../../utils/mailer');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { deviceClass } = require('../../utils/device');
const { getMailConfig, isMailConfigured, missingMailSettings, publicRegistrationEnabled } = require('../../config/env');

// Self-registration and password recovery. Both sit on top of the existing
// account model and the same bcrypt, lockout and session rules as login.

const PUBLIC_ROLE_KEY = 'PATIENT';
const RESET_TOKEN_MINUTES = 30;
const RESET_EMAILS_PER_HOUR = 3;

const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');

function invalidLink() {
    return new HttpError(400, 'This reset link is invalid, has expired or was already used. Request a new one.', { code: 'INVALID_RESET_LINK' });
}

// ---- Registration ------------------------------------------------------------------------------

// The only role a public sign-up can ever receive. It is created with no
// permissions and registration refuses to run if someone has granted it any, so
// a self-registered account can never reach hospital data by accident.
async function ensurePublicRole() {
    const role = await prisma.role.upsert({
        where: { key: PUBLIC_ROLE_KEY },
        create: { key: PUBLIC_ROLE_KEY, name: 'Patient (public account)', description: 'Created by self-registration. Holds no hospital permissions.', isSystem: true },
        update: {}
    });

    const granted = await prisma.rolePermission.count({ where: { roleId: role.id } });

    if (granted > 0) {
        throw new HttpError(503, 'Public registration is unavailable because the public account role has been given permissions. Ask an administrator.', { code: 'REGISTRATION_MISCONFIGURED' });
    }

    return role;
}

function emailTaken() {
    return new HttpError(409, 'An account with this email already exists. Sign in instead, or use "Forgot password".', { code: 'EMAIL_EXISTS' });
}

async function register({ fullName, email, password }, req) {
    if (!publicRegistrationEnabled()) {
        throw new HttpError(403, 'Self-registration is switched off. Ask a hospital administrator to create your account.', { code: 'REGISTRATION_DISABLED' });
    }

    const role = await ensurePublicRole();

    if (await prisma.userAccount.findUnique({ where: { email }, select: { id: true } })) throw emailTaken();

    const passwordHash = await bcrypt.hash(password, 12);
    let user;

    try {
        user = await prisma.userAccount.create({
            data: { email, passwordHash, displayName: fullName, roleId: role.id, isActive: true, mustChangePassword: false },
            select: { id: true, displayName: true }
        });
    } catch (error) {
        // Two people registering the same address at once: the unique index decides.
        if (error && error.code === 'P2002') throw emailTaken();

        throw error;
    }

    await recordAudit({
        req,
        actor: { id: user.id, displayName: user.displayName, role: PUBLIC_ROLE_KEY },
        action: 'USER_REGISTERED',
        entityType: 'UserAccount',
        entityId: user.id,
        summary: `Public registration from ${deviceClass(req)}`
    });

    return { message: 'Your account has been created. You can now sign in. It has no hospital access until an administrator assigns it.' };
}

// ---- Forgot password -----------------------------------------------------------------------------

// Per-address throttle on top of the per-IP limiter, so one mailbox cannot be flooded.
const recentRequests = new Map();

function allowForEmail(email) {
    const now = Date.now();
    const key = crypto.createHash('sha256').update(email).digest('hex');
    const recent = (recentRequests.get(key) || []).filter(time => now - time < 3600000);

    if (recent.length >= RESET_EMAILS_PER_HOUR) {
        recentRequests.set(key, recent);

        return false;
    }

    recent.push(now);
    recentRequests.set(key, recent);

    if (recentRequests.size > 5000) {
        for (const [entry, times] of recentRequests) {
            if (times.every(time => now - time >= 3600000)) recentRequests.delete(entry);
        }
    }

    return true;
}

async function processResetRequest(email, req) {
    if (!allowForEmail(email)) return;

    const user = await prisma.userAccount.findUnique({ where: { email }, include: { employee: true } });

    if (!user || !user.isActive) return;

    const employmentStatus = user.employee ? user.employee.status : 'ACTIVE';

    if (!['ACTIVE', 'ON_LEAVE'].includes(employmentStatus)) return;

    // 256 random bits. Only the hash is stored, so the database cannot be used to reset anyone.
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + RESET_TOKEN_MINUTES * 60000);

    // A new request replaces every earlier unused link.
    await prisma.$transaction([
        prisma.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
        prisma.passwordResetToken.create({
            data: { userId: user.id, tokenHash: hashToken(token), expiresAt, requestedIp: req && req.ip ? req.ip : null, userAgent: deviceClass(req) }
        })
    ]);

    const link = `${getMailConfig().publicUrl}/#/reset-password?token=${token}`;

    await mailer.sendMail({
        to: user.email,
        subject: 'Reset your Medicare HMS password',
        text: [
            `Hello ${user.displayName},`,
            '',
            'We received a request to reset the password of your Medicare HMS account.',
            `Open this link to choose a new password (it works once and expires in ${RESET_TOKEN_MINUTES} minutes):`,
            '',
            link,
            '',
            'If you did not ask for this, ignore this email. Your password has not been changed.',
            'We will never ask you to send your password by email.'
        ].join('\n'),
        html: `<p>Hello ${user.displayName.replace(/[<>&"]/g, '')},</p><p>We received a request to reset the password of your Medicare HMS account.</p><p><a href="${link}">Choose a new password</a><br><small>The link works once and expires in ${RESET_TOKEN_MINUTES} minutes.</small></p><p>If you did not ask for this, ignore this email. Your password has not been changed. We will never ask you to send your password by email.</p>`
    });

    await recordAudit({
        req,
        actor: { id: user.id, displayName: user.displayName, role: null },
        action: 'PASSWORD_RESET_REQUESTED',
        entityType: 'UserAccount',
        entityId: user.id,
        summary: `Password reset link emailed (requested from ${deviceClass(req)})`
    });
}

// Returns at once, whether or not the address has an account, so the response
// cannot be used to find out which addresses are registered. The work (lookup,
// token, email) continues in the background; `done` exists for tests.
function requestPasswordReset(email, req) {
    if (!isMailConfigured()) {
        throw new HttpError(
            503,
            'Password reset by email is not set up on this server yet. Please ask a hospital administrator to reset your password.',
            { code: 'EMAIL_NOT_CONFIGURED', details: { missing: missingMailSettings() } }
        );
    }

    const done = processResetRequest(email, req).catch(error => {
        // Never log the address or the link: only what kind of failure it was.
        console.error('[password-reset] email could not be sent:', (error && (error.code || error.name)) || 'Error');
    });

    return { done };
}

// ---- Verify and use a reset link ---------------------------------------------------------------------

async function findUsableToken(token) {
    const record = await prisma.passwordResetToken.findUnique({
        where: { tokenHash: hashToken(token) },
        include: { user: { include: { employee: true } } }
    });

    if (!record || record.usedAt || record.expiresAt <= new Date() || !record.user.isActive) return null;

    const employmentStatus = record.user.employee ? record.user.employee.status : 'ACTIVE';

    return ['ACTIVE', 'ON_LEAVE'].includes(employmentStatus) ? record : null;
}

async function verifyResetToken(token) {
    const record = await findUsableToken(token);

    if (!record) throw invalidLink();

    // Nothing about the account is returned, only that the link can be used.
    return { valid: true, expiresAt: record.expiresAt };
}

async function resetPassword({ token, newPassword }, req) {
    const record = await findUsableToken(token);

    if (!record) throw invalidLink();

    if (await bcrypt.compare(newPassword, record.user.passwordHash)) {
        throw new HttpError(400, 'Choose a password you are not using now.', { code: 'SAME_PASSWORD' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await prisma.$transaction(async tx => {
        // Claim the link atomically: of two simultaneous uses only one can succeed.
        const claimed = await tx.passwordResetToken.updateMany({
            where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
            data: { usedAt: new Date() }
        });

        if (claimed.count !== 1) throw invalidLink();

        await tx.passwordResetToken.updateMany({ where: { userId: record.userId, usedAt: null }, data: { usedAt: new Date() } });

        await tx.userAccount.update({
            where: { id: record.userId },
            data: { passwordHash, mustChangePassword: false, tokenVersion: { increment: 1 }, failedLoginCount: 0, lockedUntil: null }
        });

        // Every signed-in browser and phone must sign in again.
        await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }, { timeout: 20000, maxWait: 10000 });

    await recordAudit({
        req,
        actor: { id: record.userId, displayName: record.user.displayName, role: null },
        action: 'PASSWORD_RESET_COMPLETED',
        entityType: 'UserAccount',
        entityId: record.userId,
        summary: `Password reset with an emailed link (${deviceClass(req)}); all sessions ended`
    });

    return { message: 'Your password has been reset. Sign in with your new password.' };
}

module.exports = {
    PUBLIC_ROLE_KEY,
    RESET_TOKEN_MINUTES,
    register,
    requestPasswordReset,
    verifyResetToken,
    resetPassword,
    // exported for tests
    hashToken
};
