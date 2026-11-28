const prisma = require('../../src/config/database');

const departments = [
    { code: 'GEN', name: 'General Medicine' },
    { code: 'CARD', name: 'Cardiology' },
    { code: 'NEUR', name: 'Neurology' },
    { code: 'ORTH', name: 'Orthopedics' },
    { code: 'PED', name: 'Pediatrics' },
    { code: 'EMER', name: 'Emergency Medicine' },
    { code: 'GYN', name: 'Gynecology' },
    { code: 'SURG', name: 'General Surgery' },
    { code: 'NURS', name: 'Nursing' },
    { code: 'LAB', name: 'Laboratory' },
    { code: 'PHARM', name: 'Pharmacy' }
];

async function main() {
    for (const department of departments) {
        await prisma.department.upsert({
            where: { code: department.code },
            update: {
                name: department.name,
                isActive: true
            },
            create: department
        });
    }

    console.log('Departments created successfully!');
    console.log(`Total departments: ${departments.length}`);
}

main()
    .catch(error => {
        console.error('Department seeding failed:', error.message);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());