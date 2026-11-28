const prisma = require('../../config/database');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;

const ACCESS_TOKEN_EXPIRY = '15m';
const REFRESH_TOKEN_DAYS = 7;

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

async function saveRefreshToken(userId, token, req) {
    const expiresAt = new Date();

    expiresAt.setDate(
        expiresAt.getDate() + REFRESH_TOKEN_DAYS
    );

    await prisma.refreshToken.create({
        data: {
            userId,
            tokenHash: hashRefreshToken(token),
            expiresAt,
            userAgent: req?.get('user-agent') || null,
            ipAddress: req?.ip || null
        }
    });
}

// LOGIN
async function login(email, password, req) {
    const user = await prisma.userAccount.findUnique({
        where: { email },
        include: {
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
        }
    });

    if (!user) {
        throw new Error('Invalid email or password.');
    }

    if (!user.isActive) {
        throw new Error('Your account is inactive.');
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
        throw new Error('Account temporarily locked. Please try again later.');
    }

    const employeeStatus = getEmployeeStatus(user);

    if (!checkEmploymentStatus(employeeStatus)) {
        throw new Error('Your employment status does not permit login.');
    }

    const passwordMatches = await bcrypt.compare(
        password,
        user.passwordHash
    );

    if (!passwordMatches) {
        const attempts = user.failedLoginCount + 1;

        const updateData = {
            failedLoginCount: { increment: 1 }
        };

        if (attempts >= MAX_LOGIN_ATTEMPTS) {
            updateData.lockedUntil = new Date(
                Date.now() + LOCK_DURATION_MINUTES * 60 * 1000
            );
        }

        await prisma.userAccount.update({
            where: { id: user.id },
            data: updateData
        });

        throw new Error(
            attempts >= MAX_LOGIN_ATTEMPTS
                ? 'Too many failed attempts. Account locked for 15 minutes.'
                : 'Invalid email or password.'
        );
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

    const accessToken = generateAccessToken(
        user,
        employeeStatus
    );

    const refreshToken = generateRefreshToken();

    await saveRefreshToken(
        user.id,
        refreshToken,
        req
    );

    const permissions = user.role.permissions.map(item => ({
        key: item.permission.key,
        scope: item.scope
    }));

    return {
        accessToken,
        refreshToken,
        user: {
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
            permissions
        }
    };
}

// REFRESH ACCESS TOKEN
async function refresh(refreshToken, req) {
    if (!refreshToken) {
        throw new Error('Refresh token is required.');
    }

    const tokenHash = hashRefreshToken(refreshToken);

    const storedToken = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        include: {
            user: {
                include: {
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
                }
            }
        }
    });

    if (
        !storedToken ||
        storedToken.revokedAt ||
        storedToken.expiresAt <= new Date()
    ) {
        throw new Error('Invalid or expired refresh token.');
    }

    const user = storedToken.user;
    const employeeStatus = getEmployeeStatus(user);

    if (!user.isActive || !checkEmploymentStatus(employeeStatus)) {
        throw new Error('Account is not permitted to access the system.');
    }

    const newRefreshToken = generateRefreshToken();

    const newExpiry = new Date();
    newExpiry.setDate(newExpiry.getDate() + REFRESH_TOKEN_DAYS);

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
            throw new Error('Refresh token has already been used.');
        }

        await tx.refreshToken.create({
            data: {
                userId: user.id,
                tokenHash: hashRefreshToken(newRefreshToken),
                expiresAt: newExpiry,
                userAgent: req?.get('user-agent') || null,
                ipAddress: req?.ip || null
            }
        });
    }, {
        maxWait: 10000,
        timeout: 15000
    });

    const accessToken = generateAccessToken(
        user,
        employeeStatus
    );

    return {
        accessToken,
        refreshToken: newRefreshToken,
        user: {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            role: user.role.key,
            employeeId: user.employeeId,
            employeeStatus,
            accessMode: employeeStatus === 'ON_LEAVE'
                ? 'READ_ONLY'
                : 'NORMAL'
        }
    };
}

// CHANGE PASSWORD
async function changePassword(userId, currentPassword, newPassword) {
    const user = await prisma.userAccount.findUnique({
        where: { id: userId }
    });

    if (!user || !user.isActive) {
        throw new Error('Account is unavailable.');
    }

    const passwordMatches = await bcrypt.compare(
        currentPassword,
        user.passwordHash
    );

    if (!passwordMatches) {
        throw new Error('Current password is incorrect.');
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
    changePassword
};