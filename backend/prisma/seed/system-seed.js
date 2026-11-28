const path = require('path');

require('dotenv').config({
    path: path.resolve(__dirname, '../../.env')
});

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

const permissionData = require('../permissions.matrix.json');

const VALID_SCOPES = ['ALL', 'ASSIGNED', 'OWN'];

async function seedSystemData() {
    console.log('Starting Medicare HMS system seeding...\n');

    const { roles, permissions, matrix } = permissionData;

    // Validate JSON structure
    if (!roles || !permissions || !matrix) {
        throw new Error('Invalid permissions.matrix.json structure.');
    }

    if (roles.length !== 9) {
        throw new Error(`Expected 9 roles, found ${roles.length}.`);
    }

    // Validate role assignments
    for (const role of roles) {
        if (!matrix[role]) {
            throw new Error(`Missing permission matrix for ${role}`);
        }
    }

    // Validate declared permissions
    const declared = new Set(permissions.map(p => p.key));

    const assigned = new Set(
        Object.values(matrix).flatMap(p => Object.keys(p))
    );

    const undeclared = [...assigned].filter(
        key => !declared.has(key)
    );

    if (undeclared.length) {
        throw new Error(
            `Undeclared permissions: ${undeclared.join(', ')}`
        );
    }

    // Validate scopes
    for (const [role, entries] of Object.entries(matrix)) {
        for (const [key, scope] of Object.entries(entries)) {
            if (!VALID_SCOPES.includes(scope)) {
                throw new Error(
                    `Invalid scope ${scope} for ${role}: ${key}`
                );
            }
        }
    }

    // 1. Create missing roles
    const roleData = roles.map(roleKey => ({
        key: roleKey,
        name: roleKey
            .split('_')
            .map(word =>
                word.charAt(0) + word.slice(1).toLowerCase()
            )
            .join(' '),
        description: `System role: ${roleKey}`,
        isSystem: true
    }));

    const roleResult = await prisma.role.createMany({
        data: roleData,
        skipDuplicates: true
    });

    console.log(`Roles inserted: ${roleResult.count}`);

    // 2. Create missing permissions
    const permissionResult = await prisma.permission.createMany({
        data: permissions.map(permission => ({
            key: permission.key,
            module: permission.module,
            description: permission.description
        })),
        skipDuplicates: true
    });

    console.log(`Permissions inserted: ${permissionResult.count}`);

    // 3. Fetch role and permission IDs
    const roleRecords = await prisma.role.findMany({
        where: {
            key: { in: roles }
        },
        select: {
            id: true,
            key: true
        }
    });

    const permissionRecords = await prisma.permission.findMany({
        where: {
            key: { in: permissions.map(p => p.key) }
        },
        select: {
            id: true,
            key: true
        }
    });

    const roleMap = new Map(
        roleRecords.map(role => [role.key, role.id])
    );

    const permissionMap = new Map(
        permissionRecords.map(permission => [
            permission.key,
            permission.id
        ])
    );

    if (roleMap.size !== roles.length) {
        throw new Error('Not all roles were found in the database.');
    }

    if (permissionMap.size !== permissions.length) {
        throw new Error('Not all permissions were found in the database.');
    }

    // 4. Prepare role-permission assignments
    const assignments = [];

    for (const [roleKey, rolePermissions] of Object.entries(matrix)) {
        for (const [permissionKey, scope] of Object.entries(rolePermissions)) {
            assignments.push({
                roleId: roleMap.get(roleKey),
                permissionId: permissionMap.get(permissionKey),
                scope
            });
        }
    }

    // 5. Insert missing assignments
    const assignmentResult = await prisma.rolePermission.createMany({
        data: assignments,
        skipDuplicates: true
    });

    console.log(`Role-permission assignments inserted: ${assignmentResult.count}`);

    // 6. Verify database counts
    const [roleCount, permissionCount, assignmentCount] =
        await Promise.all([
            prisma.role.count(),
            prisma.permission.count(),
            prisma.rolePermission.count()
        ]);

    console.log('\n================================');
    console.log('MEDICARE HMS SYSTEM SEED RESULT');
    console.log('================================');
    console.log(`Total roles: ${roleCount}`);
    console.log(`Total permissions: ${permissionCount}`);
    console.log(`Total assignments: ${assignmentCount}`);
    console.log('================================');

    if (roleCount < 9 || permissionCount < 74) {
        throw new Error('System seed verification failed.');
    }

    console.log('\nSystem seeding completed successfully!');
}

seedSystemData()
    .catch(error => {
        console.error('\nSystem seeding failed:');
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });