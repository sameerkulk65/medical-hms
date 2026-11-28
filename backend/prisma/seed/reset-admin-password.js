require('dotenv').config({ quiet: true });

const bcrypt = require('bcryptjs');
const prisma = require('../../src/config/database');
const { askHidden } = require('./prompt');

async function resetPassword() {
    try {
        // Usage: node reset-admin-password.js [email]
        // (RESET_ADMIN_EMAIL also works). Defaults to the original admin account.
        const email = (
            process.argv[2] ||
            process.env.RESET_ADMIN_EMAIL ||
            'admin@hospital.me'
        ).trim().toLowerCase();

        const user = await prisma.userAccount.findUnique({
            where: { email }
        });

        if (!user) {
            throw new Error(`No account found for ${email}. Pass the email as an argument.`);
        }

        const password = await askHidden('Enter the new password (12-72 characters, hidden): ');

        if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
            throw new Error('Password must be at least 12 characters and at most 72 bytes.');
        }

        const confirm = await askHidden('Confirm the new password: ');

        if (password !== confirm) {
            throw new Error('Passwords do not match.');
        }

        const passwordHash = await bcrypt.hash(password, 12);

        await prisma.$transaction(async tx => {
            await tx.userAccount.update({
                where: { id: user.id },
                data: {
                    passwordHash,
                    mustChangePassword: true,
                    tokenVersion: { increment: 1 },
                    failedLoginCount: 0,
                    lockedUntil: null
                }
            });

            await tx.refreshToken.updateMany({
                where: {
                    userId: user.id,
                    revokedAt: null
                },
                data: {
                    revokedAt: new Date()
                }
            });
        });

        // Read the stored hash back and confirm the typed password matches it.
        const saved = await prisma.userAccount.findUnique({
            where: { id: user.id },
            select: { passwordHash: true, isActive: true, failedLoginCount: true, lockedUntil: true }
        });
        const verified = await bcrypt.compare(password, saved.passwordHash);

        console.log('\nPassword reset successfully.');
        console.log('Email:', email);
        console.log('Stored password verified against what you typed:', verified ? 'YES' : 'NO');
        console.log('Account active:', saved.isActive, '| failed attempts:', saved.failedLoginCount, '| locked:', Boolean(saved.lockedUntil));
        console.log('Mandatory password change at next login: Yes');

        if (!verified) process.exitCode = 1;
    } catch (error) {
        console.error('\nPassword reset failed:', error.message);
        process.exitCode = 1;
    } finally {
        await prisma.$disconnect();
    }
}

resetPassword();
