require('dotenv').config();

const readline = require('readline');
const bcrypt = require('bcryptjs');
const prisma = require('../../src/config/database');

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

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
            throw new Error('Administrator account not found.');
        }

        const password = await new Promise(resolve => {
            rl.question('Enter your new password (minimum 12 characters): ', resolve);
        });

        if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
            throw new Error('Password must be at least 12 characters and at most 72 bytes.');
        }

        const confirm = await new Promise(resolve => {
            rl.question('Confirm your new password: ', resolve);
        });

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

        console.log('\nAdministrator password reset successfully!');
        console.log('Email:', email);
        console.log('Password: Not displayed');
        console.log('Mandatory password change: Enabled');

    } catch (error) {
        console.error('\nPassword reset failed:', error.message);
        process.exitCode = 1;
    } finally {
        rl.close();
        await prisma.$disconnect();
    }
}

resetPassword();