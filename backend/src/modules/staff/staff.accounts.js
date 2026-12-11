const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');

// Staff login accounts: create, activate or deactivate, change role, unlock,
// reset password, end sessions. Every rule below is enforced here on the
// server; the screen only follows what these functions say is allowed.

// Only these roles may manage accounts, whatever permission rows the database
// holds. (HR Manager is read-only for staff information.)
const MANAGER_ROLES = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'];

// Super Admin accounts cannot be changed through this API by anyone, themselves
// included. That also means the last active Super Admin can never be removed here.
const PROTECTED_ROLES = ['SUPER_ADMIN'];

const SUPPORT_ROLES = ['RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'ACCOUNTANT', 'HR_MANAGER'];

// Which login roles suit which kind of employee. SUPER_ADMIN and PATIENT are
// never assignable here.
const ROLES_FOR_TYPE = {
    DOCTOR: ['DOCTOR', 'HOSPITAL_ADMIN'],
    NURSE: ['NURSE'],
    ADMINISTRATOR: ['HOSPITAL_ADMIN'],
    LAB_TECHNICIAN: SUPPORT_ROLES,
    PHARMACIST: SUPPORT_ROLES,
    RECEPTIONIST: SUPPORT_ROLES,
    ACCOUNTANT: SUPPORT_ROLES,
    HR_STAFF: SUPPORT_ROLES,
    SUPPORT_STAFF: [...SUPPORT_ROLES, 'HOUSEKEEPING'],
    DRIVER: []
};

const BCRYPT_ROUNDS = 12;

const accountSelect = {
    id: true,
    email: true,
    displayName: true,
    isActive: true,
    mustChangePassword: true,
    failedLoginCount: true,
    lockedUntil: true,
    lastLoginAt: true,
    createdAt: true,
    employeeId: true,
    role: { select: { id: true, key: true, name: true } }
};

const employeeSelect = {
    id: true,
    employeeCode: true,
    type: true,
    firstName: true,
    lastName: true,
    email: true,
    status: true,
    archivedAt: true,
    account: { select: accountSelect }
};

// ---- Rules -----------------------------------------------------------------

function isManager(actor) {
    return MANAGER_ROLES.includes(actor.role);
}

// Roles this actor may give to an employee of this type. Only a Super Admin may
// create or assign Hospital Administrator accounts.
function assignableRoles(actor, employeeType) {
    return (ROLES_FOR_TYPE[employeeType] || []).filter(role => role !== 'HOSPITAL_ADMIN' || actor.role === 'SUPER_ADMIN');
}

// Returns the reason an actor may not change this account, or null when they may.
function whyNotManageable(actor, account) {
    if (!isManager(actor)) return 'Only a Super Admin or Hospital Admin can manage staff accounts.';
    if (account.id === actor.id) return 'You cannot change your own account here. Ask another administrator.';
    if (PROTECTED_ROLES.includes(account.role.key)) return 'Super Admin accounts are protected and cannot be changed here.';
    if (account.role.key === 'HOSPITAL_ADMIN' && actor.role !== 'SUPER_ADMIN') return 'Only a Super Admin can manage Hospital Admin accounts.';
    if (!account.employeeId) return 'Only staff accounts linked to an employee record can be managed here.';

    return null;
}

async function deny(req, message, entityId, reason) {
    await recordAudit({
        req,
        action: 'STAFF_ACCOUNT_DENIED',
        entityType: 'UserAccount',
        entityId,
        summary: `${reason}: ${message}`
    });

    throw new HttpError(403, message);
}

// ---- Temporary passwords ---------------------------------------------------

// 16 characters from an alphabet without look-alikes (0/O, 1/l/I), shown as
// four groups: about 92 bits. Always has upper case, lower case and a digit.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generateTemporaryPassword() {
    for (;;) {
        const chars = Array.from({ length: 16 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]);
        const text = chars.join('');

        if (/[A-Z]/.test(text) && /[a-z]/.test(text) && /\d/.test(text)) {
            return text.match(/.{4}/g).join('-');
        }
    }
}

// ---- Presentation ----------------------------------------------------------

function presentAccount(account) {
    if (!account) return null;

    return {
        id: account.id,
        email: account.email,
        role: account.role ? { key: account.role.key, name: account.role.name } : null,
        isActive: account.isActive,
        locked: Boolean(account.lockedUntil && account.lockedUntil > new Date()),
        lockedUntil: account.lockedUntil,
        lastLoginAt: account.lastLoginAt,
        mustChangePassword: account.mustChangePassword,
        createdAt: account.createdAt
    };
}

function presentEmployee(actor, employee, doctorHead = null) {
    const account = employee.account;
    const reason = account ? whyNotManageable(actor, { ...account, employeeId: employee.id }) : null;
    let roles = assignableRoles(actor, employee.type);

    if (employee.type === 'DOCTOR' && doctorHead && doctorHead.employeeId !== employee.id) {
        roles = roles.filter(role => role !== 'HOSPITAL_ADMIN');
    }

    return {
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        type: employee.type,
        name: `${employee.firstName} ${employee.lastName}`.trim(),
        email: employee.email,
        status: employee.status,
        account: presentAccount(account),
        // What this particular user may do with this row, decided by the server.
        canCreate: !account && isManager(actor) && employee.status === 'ACTIVE' && !employee.archivedAt && roles.length > 0,
        canManage: Boolean(account) && reason === null,
        assignableRoles: roles
    };
}

async function findDoctorHospitalHead(excludeAccountId = null) {
    if (typeof prisma.userAccount?.findFirst !== 'function') return null;

    return prisma.userAccount.findFirst({
        where: {
            ...(excludeAccountId ? { id: { not: excludeAccountId } } : {}),
            role: { key: 'HOSPITAL_ADMIN' },
            employee: { type: 'DOCTOR', archivedAt: null }
        },
        select: { id: true, employeeId: true, displayName: true }
    });
}

// ---- Reads -----------------------------------------------------------------

async function listAccounts(actor, { type, search, employeeId, page, limit }) {
    const where = {
        archivedAt: null,
        ...(type ? { type } : {}),
        ...(employeeId ? { id: employeeId } : {}),
        ...(search ? {
            OR: [
                { firstName: { contains: search } },
                { lastName: { contains: search } },
                { employeeCode: { contains: search } },
                { email: { contains: search } }
            ]
        } : {})
    };

    const [rows, total, doctorHead] = await Promise.all([
        prisma.employee.findMany({
            where,
            select: employeeSelect,
            orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
            skip: (page - 1) * limit,
            take: limit
        }),
        prisma.employee.count({ where }),
        findDoctorHospitalHead()
    ]);

    return { rows: rows.map(row => presentEmployee(actor, row, doctorHead)), total };
}

// ---- Writes ----------------------------------------------------------------

async function loadAccount(id) {
    const account = await prisma.userAccount.findUnique({ where: { id }, select: accountSelect });

    if (!account) throw new HttpError(404, 'Account not found.');

    return account;
}

async function createAccount(req, employeeId, roleKey) {
    const actor = req.user;

    if (!isManager(actor)) {
        return deny(req, 'Only a Super Admin or Hospital Admin can create staff accounts.', employeeId, 'Create refused');
    }

    const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: employeeSelect });

    if (!employee || employee.archivedAt) throw new HttpError(404, 'Staff member not found.');
    if (employee.status !== 'ACTIVE') throw new HttpError(409, 'Only an active staff member can be given a login.');
    if (employee.account) throw new HttpError(409, 'This staff member already has a login account.');

    const allowed = assignableRoles(actor, employee.type);

    if (!allowed.includes(roleKey)) {
        return deny(
            req,
            allowed.length === 0
                ? 'This kind of staff member cannot be given a login.'
                : `That role cannot be given to a ${employee.type.toLowerCase().replace(/_/g, ' ')} by you. Allowed: ${allowed.join(', ')}.`,
            employeeId,
            `Create refused for role ${roleKey}`
        );
    }

    const email = employee.email.trim().toLowerCase();
    const role = await prisma.role.findUnique({ where: { key: roleKey }, select: { id: true, key: true, name: true } });

    if (!role) throw new HttpError(409, 'That role is not set up in this database.');

    if (employee.type === 'DOCTOR' && roleKey === 'HOSPITAL_ADMIN') {
        const currentHead = await findDoctorHospitalHead();

        if (currentHead) {
            throw new HttpError(409, `Dr. ${currentHead.displayName} is already assigned as Hospital Head. Only one doctor can hold Hospital Head access at a time.`);
        }
    }

    // Hash before the transaction so the database is not held open while bcrypt runs.
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await bcrypt.hash(temporaryPassword, BCRYPT_ROUNDS);

    let created;

    try {
        created = await prisma.$transaction(async tx => {
            if (await tx.userAccount.findUnique({ where: { email }, select: { id: true } })) {
                throw new HttpError(409, 'Another account already uses this staff member\'s email address.');
            }

            return tx.userAccount.create({
                data: {
                    email,
                    passwordHash,
                    displayName: `${employee.firstName} ${employee.lastName}`.trim(),
                    roleId: role.id,
                    employeeId: employee.id,
                    isActive: true,
                    mustChangePassword: true
                },
                select: accountSelect
            });
        });
    } catch (error) {
        if (error && error.code === 'P2002') throw new HttpError(409, 'A login already exists for this staff member or email address.');

        throw error;
    }

    await recordAudit({
        req,
        action: 'STAFF_ACCOUNT_CREATE',
        entityType: 'UserAccount',
        entityId: created.id,
        summary: `Login created for ${employee.employeeCode} with role ${role.key} (password change required at first sign-in)`,
        after: { role: role.key, employeeId: employee.id, mustChangePassword: true }
    });

    return { account: presentAccount({ ...created, role }), temporaryPassword };
}

async function updateAccount(req, id, { isActive, role: roleKey, unlock }) {
    const actor = req.user;
    const account = await loadAccount(id);
    const reason = whyNotManageable(actor, account);

    if (reason) return deny(req, reason, id, 'Update refused');

    const data = {};
    const before = { role: account.role.key, isActive: account.isActive };
    const after = {};
    let endSessions = false;

    if (roleKey !== undefined && roleKey !== account.role.key) {
        const employee = await prisma.employee.findUnique({ where: { id: account.employeeId }, select: { type: true } });
        const allowed = employee ? assignableRoles(actor, employee.type) : [];

        if (!allowed.includes(roleKey)) {
            return deny(req, `That role cannot be given to this staff member by you. Allowed: ${allowed.join(', ') || 'none'}.`, id, `Role change refused (${roleKey})`);
        }

        if (employee?.type === 'DOCTOR' && roleKey === 'HOSPITAL_ADMIN') {
            const currentHead = await findDoctorHospitalHead(account.id);

            if (currentHead) {
                throw new HttpError(409, `Dr. ${currentHead.displayName} is already assigned as Hospital Head. Only one doctor can hold Hospital Head access at a time.`);
            }
        }

        const role = await prisma.role.findUnique({ where: { key: roleKey }, select: { id: true } });

        if (!role) throw new HttpError(409, 'That role is not set up in this database.');

        data.roleId = role.id;
        after.role = roleKey;
        endSessions = true; // permissions change: old access passes must stop working
    }

    if (isActive !== undefined && isActive !== account.isActive) {
        data.isActive = isActive;
        after.isActive = isActive;

        if (isActive) {
            data.failedLoginCount = 0;
            data.lockedUntil = null;
        } else {
            endSessions = true;
        }
    }

    if (unlock) {
        data.failedLoginCount = 0;
        data.lockedUntil = null;
        after.unlocked = true;
    }

    if (Object.keys(data).length === 0) throw new HttpError(400, 'Nothing to change.');

    await prisma.$transaction(async tx => {
        await tx.userAccount.update({
            where: { id },
            data: { ...data, ...(endSessions ? { tokenVersion: { increment: 1 } } : {}) }
        });

        if (endSessions) {
            await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
        }
    });

    const parts = [];

    if (after.role) parts.push(`role ${before.role} to ${after.role}`);
    if (after.isActive !== undefined) parts.push(after.isActive ? 'activated' : 'deactivated');
    if (after.unlocked) parts.push('unlocked');

    await recordAudit({
        req,
        action: 'STAFF_ACCOUNT_UPDATE',
        entityType: 'UserAccount',
        entityId: id,
        summary: `Account ${parts.join(', ')}${endSessions ? ' (sessions ended)' : ''}`,
        before,
        after
    });

    return presentAccount(await loadAccount(id));
}

async function resetPassword(req, id) {
    const actor = req.user;
    const account = await loadAccount(id);
    const reason = whyNotManageable(actor, account);

    if (reason) return deny(req, reason, id, 'Password reset refused');

    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await bcrypt.hash(temporaryPassword, BCRYPT_ROUNDS);
    const now = new Date();

    await prisma.$transaction(async tx => {
        await tx.userAccount.update({
            where: { id },
            data: {
                passwordHash,
                mustChangePassword: true,
                failedLoginCount: 0,
                lockedUntil: null,
                tokenVersion: { increment: 1 }
            }
        });

        // Every signed-in device ends, and any emailed reset link stops working.
        await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
        await tx.passwordResetToken.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: now } });
    });

    await recordAudit({
        req,
        action: 'STAFF_ACCOUNT_PASSWORD_RESET',
        entityType: 'UserAccount',
        entityId: id,
        summary: 'Temporary password issued; all sessions ended; password change required at next sign-in',
        after: { mustChangePassword: true }
    });

    return { account: presentAccount(await loadAccount(id)), temporaryPassword };
}

async function revokeSessions(req, id) {
    const actor = req.user;
    const account = await loadAccount(id);
    const reason = whyNotManageable(actor, account);

    if (reason) return deny(req, reason, id, 'Session revoke refused');

    const result = await prisma.$transaction(async tx => {
        await tx.userAccount.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });

        return tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    });

    await recordAudit({
        req,
        action: 'STAFF_ACCOUNT_SESSIONS_REVOKED',
        entityType: 'UserAccount',
        entityId: id,
        summary: `Ended ${result.count} session${result.count === 1 ? '' : 's'} of this account`,
        after: { count: result.count }
    });

    return result.count;
}

module.exports = {
    MANAGER_ROLES,
    assignableRoles,
    whyNotManageable,
    generateTemporaryPassword,
    listAccounts,
    createAccount,
    updateAccount,
    resetPassword,
    revokeSessions
};
