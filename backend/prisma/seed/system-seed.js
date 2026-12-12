const path = require('path');

require('dotenv').config({
    path: path.resolve(__dirname, '../../.env')
});

const { PrismaClient } = require('@prisma/client');
const { isSqliteUrl, runtimeUrl } = require('../../src/config/sqlite');

const prisma = new PrismaClient({
    datasourceUrl: isSqliteUrl(process.env.DATABASE_URL) ? runtimeUrl(process.env.DATABASE_URL) : undefined
});

const permissionData = require('../permissions.matrix.json');

const VALID_SCOPES = ['ALL', 'ASSIGNED', 'OWN'];

async function seedSystemData() {
    console.log('Starting Medicare HMS system seeding...\n');

    if (isSqliteUrl(process.env.DATABASE_URL)) {
        await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 30000');
    }

    const { roles, permissions, matrix } = permissionData;

    // Validate JSON structure
    if (!roles || !permissions || !matrix) {
        throw new Error('Invalid permissions.matrix.json structure.');
    }

    if (roles.length !== 10) {
        throw new Error(`Expected 10 roles, found ${roles.length}.`);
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

    // SQLite's createMany has no "skip duplicates" option, so only the missing rows are inserted.
    // Existing rows are never touched.
    const existingRoles = new Set((await prisma.role.findMany({ select: { key: true } })).map(role => role.key));
    const newRoles = roleData.filter(role => !existingRoles.has(role.key));
    const roleResult = newRoles.length ? await prisma.role.createMany({ data: newRoles }) : { count: 0 };

    console.log(`Roles inserted: ${roleResult.count}`);

    // 2. Create missing permissions
    const existingPermissions = new Set((await prisma.permission.findMany({ select: { key: true } })).map(permission => permission.key));
    const newPermissions = permissions
        .filter(permission => !existingPermissions.has(permission.key))
        .map(permission => ({
            key: permission.key,
            module: permission.module,
            description: permission.description
        }));
    const permissionResult = newPermissions.length ? await prisma.permission.createMany({ data: newPermissions }) : { count: 0 };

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
    const existingAssignments = new Set((await prisma.rolePermission.findMany({ select: { roleId: true, permissionId: true } }))
        .map(item => `${item.roleId}:${item.permissionId}`));
    const newAssignments = assignments.filter(item => !existingAssignments.has(`${item.roleId}:${item.permissionId}`));
    const assignmentResult = newAssignments.length ? await prisma.rolePermission.createMany({ data: newAssignments }) : { count: 0 };

    console.log(`Role-permission assignments inserted: ${assignmentResult.count}`);

    // Ensure hospital profile exists
    await prisma.hospitalSettings.upsert({
        where: { id: 'singleton' },
        create: {
            id: 'singleton',
            name: 'Shri Krishna Hospital',
            legalName: 'KPME/BGK/2026/00123',
            address: 'Near Bus Stand, Main Road, Jamkhandi, Dist. Bagalkot, Karnataka - 587301',
            phone: '+91 98765 43210',
            email: 'billing@shrikrishnahospital.in',
            taxNumber: '29AABCS1234F1Z5'
        },
        update: {}
    });

    // 5b. Default clinical and support departments (idempotent: existing records keep custom names/status)
    const defaultDepartments = [
        { code: 'GEN', name: 'General Medicine' },
        { code: 'CARD', name: 'Cardiology' },
        { code: 'NEUR', name: 'Neurology' },
        { code: 'ORTH', name: 'Orthopedics' },
        { code: 'PED', name: 'Pediatrics' },
        { code: 'EMER', name: 'Emergency Medicine' },
        { code: 'GYN', name: 'Gynecology & Obstetrics' },
        { code: 'SURG', name: 'General Surgery' },
        { code: 'ENT', name: 'ENT' },
        { code: 'OPHTH', name: 'Ophthalmology' },
        { code: 'DERM', name: 'Dermatology' },
        { code: 'RAD', name: 'Radiology' },
        { code: 'ANES', name: 'Anesthesiology' },
        { code: 'NURS', name: 'Nursing' },
        { code: 'LAB', name: 'Laboratory' },
        { code: 'PHARM', name: 'Pharmacy' }
    ];

    for (const department of defaultDepartments) {
        await prisma.department.upsert({
            where: { code: department.code },
            update: {},
            create: { ...department, isActive: true }
        });
    }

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

    if (roleCount < 10 || permissionCount < 80) {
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