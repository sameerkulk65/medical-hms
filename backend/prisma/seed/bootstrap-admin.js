require('dotenv').config();

const bcrypt = require('bcryptjs');
const prisma = require('../../src/config/database');

async function bootstrapAdmin() {
    const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
    const displayName = process.env.BOOTSTRAP_ADMIN_NAME?.trim();

    if (!email || !password || !displayName) {
        throw new Error(
            'Set BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD and BOOTSTRAP_ADMIN_NAME in .env'
        );
    }

    if (password.length < 12) {
        throw new Error('Administrator password must contain at least 12 characters.');
    }

    const existingAdmin = await prisma.userAccount.findFirst({
        where: {
            role: {
                key: 'SUPER_ADMIN'
            }
        }
    });

    if (existingAdmin) {
        throw new Error(
            'A SUPER_ADMIN account already exists. Bootstrap cancelled.'
        );
    }

    const role = await prisma.role.findUnique({
        where: {
            key: 'SUPER_ADMIN'
        }
    });

    if (!role) {
        throw new Error('SUPER_ADMIN role not found. Run the system seed first.');
    }

    const existingEmail = await prisma.userAccount.findUnique({
        where: { email }
    });

    if (existingEmail) {
        throw new Error('This email is already registered.');
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const admin = await prisma.userAccount.create({
        data: {
            email,
            passwordHash,
            displayName,
            roleId: role.id,
            isActive: true,
            mustChangePassword: true
        }
    });

    console.log('\n================================');
    console.log('MEDICARE HMS ADMIN CREATED');
    console.log('================================');
    console.log('Email:', admin.email);
    console.log('Role: SUPER_ADMIN');
    console.log('Password: Not displayed');
    console.log('Password change required: Yes');
    console.log('================================\n');
}

bootstrapAdmin()
    .catch(error => {
        console.error('Administrator setup failed:', error.message);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });