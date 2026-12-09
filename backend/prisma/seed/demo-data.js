// Demonstration data for Medicare HMS V2.
//
//   npm run seed:demo            asks you to confirm the target database
//   npm run seed:demo -- --yes   skips the question (still refuses production)
//   npm run seed:demo -- --check prints the target and what already exists, writes nothing
//
// Safe to run repeatedly: every demo record has a fixed identifier (see
// demo-fixtures.js) and is created only if it does not exist yet. Nothing is
// deleted or overwritten, the administrator account is never touched, and
// invoices, payments, stock, lab results and prescriptions are created through
// the same services the application uses, so the same rules apply to them.
require('dotenv').config({ quiet: true });

const readline = require('readline');
const fixtures = require('./demo-fixtures');

function fail(message) {
    console.error(`\n[demo-seed] ${message}\n`);
    process.exit(1);
}

// ---- Safety checks (before anything touches the database) --------------------

function describeTarget() {
    const raw = process.env.DATABASE_URL;

    if (!raw) fail('DATABASE_URL is not configured (backend/.env).');

    const sqlite = require('../../src/config/sqlite');

    if (!sqlite.isSqliteUrl(raw)) fail('DATABASE_URL must be a SQLite file address (file:...). Nothing was written.');

    let file;

    try {
        file = sqlite.resolveDatabasePath(raw).replace(/\\/g, '/');
    } catch {
        fail('DATABASE_URL is not a valid SQLite file address.');
    }

    return {
        database: file.split('/').pop(),
        // The folder is shown so the right file can be confirmed; there is no password in a SQLite address.
        host: file.slice(0, file.lastIndexOf('/')) || '/',
        pooled: false,
        path: file
    };
}

function refuseProduction(target) {
    const markers = [process.env.NODE_ENV, process.env.APP_ENV, process.env.VERCEL_ENV, target.database, target.path];

    if (markers.some(value => /prod/i.test(String(value || '')))) {
        fail('This looks like a production environment or database. Demo data is for development only. Nothing was written.');
    }
}

function ask(question) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

        rl.question(question, answer => {
            rl.close();
            resolve(answer.trim());
        });
    });
}

async function confirmTarget(target, args) {
    console.log(`Target database : ${target.database}`);
    console.log(`Folder          : ${target.host}`);

    if (args.includes('--yes') || args.includes('--check')) return;

    if (!process.stdin.isTTY) {
        fail('Not an interactive terminal. Re-run with --yes to confirm this is the intended development database.');
    }

    const answer = await ask(`Type the database name (${target.database}) to add demonstration records: `);

    if (answer !== target.database) fail('Confirmation did not match. Nothing was written.');
}

// ---- Helpers ------------------------------------------------------------------

const tally = {};

function count(kind, created) {
    tally[kind] = tally[kind] || { created: 0, existing: 0 };
    tally[kind][created ? 'created' : 'existing'] += 1;
}

const DAY = 86400000;

async function main() {
    const args = process.argv.slice(2);
    const target = describeTarget();

    refuseProduction(target);
    await confirmTarget(target, args);

    const prisma = require('../../src/config/database');
    const { dayRangeInTimeZone, getHospitalTimeZone } = require('../../src/utils/time');
    const { toCents, fromCents } = require('../../src/utils/parse');
    const pharmacy = require('../../src/modules/pharmacy/pharmacy.service');
    const lab = require('../../src/modules/lab/lab.service');
    const billing = require('../../src/modules/billing/billing.service');

    try {
        const admin = await prisma.userAccount.findFirst({
    where: { role: { key: 'SUPER_ADMIN' } },
    include: {
        role: {
            include: {
                permissions: {
                    include: {
                        permission: true
                    }
                }
            }
        }
    }
});
        const roleCount = await prisma.role.count();

        if (roleCount === 0) fail('No roles found. Run the system seed first (node prisma/seed/system-seed.js).');

        if (args.includes('--check')) {
            const [patients, employees, appointments, medicines, labOrders, invoices] = await Promise.all([
                prisma.patient.count({ where: { uhid: { startsWith: 'MRN-DEMO' } } }),
                prisma.employee.count({ where: { employeeCode: { startsWith: 'EMP-DEMO' } } }),
                prisma.appointment.count({ where: { appointmentNumber: { startsWith: 'DEMO-' } } }),
                prisma.medicineBatch.count({ where: { batchNumber: { startsWith: 'DEMO-' } } }),
                prisma.labOrder.count({ where: { orderNumber: { startsWith: 'DEMO-' } } }),
                prisma.invoice.count({ where: { invoiceNumber: { startsWith: 'DEMO-' } } })
            ]);

            console.log({ demoPatients: patients, demoStaff: employees, demoAppointments: appointments, demoMedicineBatches: medicines, demoLabOrders: labOrders, demoInvoices: invoices });
            console.log('Check only: nothing was written.');

            return;
        }

        // The administrator is only used to record "who created" the rows.
        const actor = {
    id: admin ? admin.id : undefined,
    displayName: 'Demo data seed',
    role: 'SUPER_ADMIN',
    employeeId: null,
    permissions: admin?.role?.permissions?.map(item => ({
        key: item.permission.key,
        scope: item.scope
    })) ?? []
};
        const tz = getHospitalTimeZone();
        const today = dayRangeInTimeZone(new Date(), tz).start;
        const at = (dayOffset, hour = 0, minute = 0) => new Date(today.getTime() + dayOffset * DAY + (hour * 60 + minute) * 60000);
        const dateOnly = text => new Date(`${text}T00:00:00.000Z`);
        const now = new Date();

        console.log('\nAdding demonstration records (existing ones are left untouched)…\n');

        // ---- Departments (must already exist) -------------------------------------
        const departments = Object.fromEntries((await prisma.department.findMany({ select: { id: true, name: true } })).map(item => [item.name, item.id]));

        for (const spec of [...fixtures.DOCTORS, ...fixtures.NURSES]) {
            if (!departments[spec.department]) fail(`Department "${spec.department}" is missing. Run: node prisma/seed/departments-seed.js`);
        }

        // ---- Staff -------------------------------------------------------------------
        const employeeIds = {};

        async function ensureStaff(spec, type) {
            const existing = await prisma.employee.findUnique({ where: { employeeCode: spec.employeeCode }, select: { id: true } });

            if (existing) {
                employeeIds[spec.key] = existing.id;
                return count(type, false);
            }

            if (await prisma.employee.findUnique({ where: { email: spec.email }, select: { id: true } })) {
                fail(`The email ${spec.email} already belongs to a different employee.`);
            }

            await prisma.$transaction(async tx => {
                const joiningDate = dateOnly(spec.joiningDate);
                const employee = await tx.employee.create({
                    data: {
                        employeeCode: spec.employeeCode,
                        type,
                        firstName: spec.firstName,
                        lastName: spec.lastName,
                        email: spec.email,
                        phone: spec.phone,
                        gender: spec.gender,
                        dateOfBirth: dateOnly(spec.dateOfBirth),
                        address: spec.address,
                        qualification: spec.qualification,
                        departmentId: departments[spec.department],
                        joiningDate,
                        status: spec.status || 'ACTIVE'
                    }
                });

                if (type === 'DOCTOR') {
                    await tx.doctorProfile.create({
                        data: {
                            employeeId: employee.id,
                            specialization: spec.specialization,
                            medicalRegistrationNumber: spec.medicalRegistrationNumber,
                            registrationCouncil: spec.registrationCouncil,
                            opdRoom: spec.opdRoom,
                            consultationFee: spec.consultationFee,
                            experienceYears: spec.experienceYears,
                            bio: spec.bio
                        }
                    });
                    await tx.doctorSchedule.createMany({ data: spec.schedules.map(item => ({ ...item, doctorId: employee.id })) });
                } else {
                    await tx.nurseProfile.create({
                        data: {
                            employeeId: employee.id,
                            nursingQualification: spec.nursingQualification,
                            nursingRegistrationNumber: spec.nursingRegistrationNumber,
                            experienceYears: spec.experienceYears,
                            availableShifts: spec.availableShifts
                        }
                    });
                }

                await tx.employmentHistory.create({
                    data: {
                        employeeId: employee.id,
                        event: 'JOINED',
                        toStatus: employee.status,
                        toDepartmentId: employee.departmentId,
                        effectiveDate: joiningDate,
                        reason: 'Demonstration data',
                        changedById: actor.id
                    }
                });

                employeeIds[spec.key] = employee.id;
            }, { timeout: 20000, maxWait: 10000 });

            count(type, true);
        }

        for (const spec of fixtures.DOCTORS) await ensureStaff(spec, 'DOCTOR');
        for (const spec of fixtures.NURSES) await ensureStaff(spec, 'NURSE');

        // ---- Patients --------------------------------------------------------------
        const patientIds = {};

        for (const spec of fixtures.PATIENTS) {
            const existing = await prisma.patient.findUnique({ where: { uhid: spec.uhid }, select: { id: true } });

            if (existing) {
                patientIds[spec.key] = existing.id;
                count('patients', false);
                continue;
            }

            const created = await prisma.patient.create({
                data: {
                    uhid: spec.uhid,
                    firstName: spec.firstName,
                    lastName: spec.lastName,
                    dateOfBirth: dateOnly(spec.dateOfBirth),
                    gender: spec.gender,
                    bloodGroup: spec.bloodGroup,
                    phone: spec.phone,
                    email: spec.email,
                    address: spec.address,
                    emergencyContactName: spec.emergencyContactName,
                    emergencyContactPhone: spec.emergencyContactPhone,
                    allergies: spec.allergies,
                    status: 'OUTPATIENT',
                    primaryDoctorId: employeeIds[spec.doctor],
                    createdById: actor.id,
                    createdAt: new Date(now.getTime() - spec.daysAgo * DAY)
                }
            });

            patientIds[spec.key] = created.id;
            count('patients', true);
        }

        // ---- Appointments ------------------------------------------------------------
        const appointments = {};

        for (const spec of fixtures.APPOINTMENTS) {
            const number = `DEMO-${spec.key.replace('A', 'APT-0')}`;
            const existing = await prisma.appointment.findUnique({ where: { appointmentNumber: number } });

            if (existing) {
                appointments[spec.key] = existing;
                count('appointments', false);
                continue;
            }

            const start = at(spec.day, spec.hour, spec.min);
            const end = new Date(start.getTime() + 30 * 60000);
            let status = spec.status;

            // Today's slots follow the clock: finished, in progress, or still to come.
            if (status === 'AUTO') status = now >= end ? 'COMPLETED' : now >= start ? 'IN_CONSULTATION' : 'SCHEDULED';

            const doctorId = employeeIds[spec.doctor];
            const live = !['CANCELLED', 'NO_SHOW'].includes(status);

            if (live) {
                const clash = await prisma.appointment.findFirst({
                    where: { doctorId, status: { notIn: ['CANCELLED', 'RESCHEDULED', 'NO_SHOW'] }, scheduledStart: { lt: end }, scheduledEnd: { gt: start } },
                    select: { appointmentNumber: true }
                });

                if (clash) {
                    console.log(`  skipped ${number}: the doctor already has ${clash.appointmentNumber} at that time`);
                    continue;
                }
            }

            const path = { COMPLETED: ['CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED'], IN_CONSULTATION: ['CHECKED_IN', 'IN_CONSULTATION'], NO_SHOW: ['NO_SHOW'], CANCELLED: ['CANCELLED'], SCHEDULED: [] }[status];
            const history = [{ fromStatus: null, toStatus: 'SCHEDULED', reason: 'Appointment booked (demo)', changedById: actor.id }];
            let previous = 'SCHEDULED';

            for (const step of path) {
                history.push({ fromStatus: previous, toStatus: step, reason: step === 'CANCELLED' ? spec.cancelReason : 'Demonstration data', changedById: actor.id });
                previous = step;
            }

            const created = await prisma.appointment.create({
                data: {
                    appointmentNumber: number,
                    patientId: patientIds[spec.patient],
                    doctorId,
                    departmentId: (await prisma.employee.findUnique({ where: { id: doctorId }, select: { departmentId: true } })).departmentId,
                    type: spec.type,
                    status,
                    scheduledStart: start,
                    scheduledEnd: end,
                    reason: spec.reason,
                    notes: 'Demonstration appointment (fictional).',
                    cancelledAt: status === 'CANCELLED' ? new Date(start.getTime() - 3600000) : null,
                    cancelReason: status === 'CANCELLED' ? spec.cancelReason : null,
                    createdById: actor.id,
                    createdAt: new Date(start.getTime() - DAY),
                    statusHistory: { create: history }
                }
            });

            appointments[spec.key] = created;
            count('appointments', true);
        }

        // ---- Pharmacy ----------------------------------------------------------------
        const supplierIds = [];

        for (const spec of fixtures.SUPPLIERS) {
            const existing = await prisma.supplier.findUnique({ where: { name: spec.name }, select: { id: true } });

            if (existing) {
                supplierIds.push(existing.id);
                count('suppliers', false);
            } else {
                supplierIds.push((await prisma.supplier.create({ data: spec })).id);
                count('suppliers', true);
            }
        }

        const categoryIds = {};
        const medicineIds = {};

        for (const spec of fixtures.MEDICINES) {
            if (!categoryIds[spec.category]) {
                categoryIds[spec.category] = (await prisma.medicineCategory.upsert({ where: { name: spec.category }, create: { name: spec.category }, update: {} })).id;
            }

            let medicine = await prisma.medicine.findFirst({ where: { name: spec.name, strength: spec.strength, form: spec.form } });

            if (medicine) {
                count('medicines', false);
            } else {
                medicine = await prisma.medicine.create({
                    data: {
                        name: spec.name, genericName: spec.generic, strength: spec.strength, form: spec.form,
                        categoryId: categoryIds[spec.category], manufacturer: spec.mfr, sellingPrice: spec.price, reorderLevel: spec.reorder
                    }
                });
                count('medicines', true);
            }

            medicineIds[spec.key] = medicine.id;

            for (const [batchNumber, expiryDays, quantity, supplierNumber] of spec.batches) {
                const present = await prisma.medicineBatch.findUnique({ where: { medicineId_batchNumber: { medicineId: medicine.id, batchNumber } }, select: { id: true } });

                if (present) {
                    count('medicine batches', false);
                    continue;
                }

                const expiryDate = at(expiryDays);
                const purchasePrice = fromCents(Math.round(spec.price * 60));
                const supplierId = supplierIds[supplierNumber - 1];

                if (expiryDays > 0) {
                    // Normal receipt: validated, and a PURCHASE_IN stock movement is written.
                    await pharmacy.receiveStock(medicine.id, { batchNumber, expiryDate, quantity, purchasePrice, supplierId }, actor);
                } else {
                    // An already-expired batch, kept to demonstrate expiry reporting.
                    await prisma.$transaction(async tx => {
                        const batch = await tx.medicineBatch.create({ data: { medicineId: medicine.id, batchNumber, expiryDate, quantity, purchasePrice, supplierId } });

                        await tx.stockMovement.create({
                            data: { itemType: 'MEDICINE_BATCH', medicineBatchId: batch.id, type: 'PURCHASE_IN', quantityChange: quantity, balanceAfter: quantity, referenceType: 'MedicineBatch', referenceId: batch.id, reason: 'Demonstration expired batch', createdById: actor.id }
                        });
                    });
                }

                count('medicine batches', true);
            }
        }

        // ---- Laboratory ----------------------------------------------------------------
        const labCategoryIds = {};
        const testIds = {};

        for (const spec of fixtures.LAB_TESTS) {
            if (!labCategoryIds[spec.category]) {
                labCategoryIds[spec.category] = (await prisma.labTestCategory.upsert({ where: { name: spec.category }, create: { name: spec.category }, update: {} })).id;
            }

            let test = await prisma.labTest.findUnique({ where: { code: spec.code } });

            if (test) {
                count('lab tests', false);
            } else {
                test = await prisma.labTest.create({
                    data: { code: spec.code, name: spec.name, categoryId: labCategoryIds[spec.category], price: spec.price, sampleType: spec.sample, unit: spec.unit, referenceRange: spec.range, turnaroundHours: spec.hours }
                });
                count('lab tests', true);
            }

            testIds[spec.code] = test.id;
        }

        const technician = { id: actor.id, role: 'LAB_TECHNICIAN', employeeId: null };

        for (const spec of fixtures.LAB_ORDERS) {
            if (await prisma.labOrder.findUnique({ where: { orderNumber: spec.number }, select: { id: true } })) {
                count('lab orders', false);
                continue;
            }

            const doctorUser = { id: actor.id, role: 'DOCTOR', employeeId: employeeIds[spec.doctor] };
            const order = await lab.createOrder(
                doctorUser, 'ALL',
                { patientId: patientIds[spec.patient], priority: spec.priority, testIds: spec.tests.map(code => testIds[code]) },
                { orderNumber: spec.number, orderedAt: at(spec.day, 8, 30) }
            );

            if (spec.plan === 'CANCELLED') {
                await lab.cancelOrder(order.id);
            } else if (spec.plan !== 'ORDERED') {
                await lab.collectSample(order.id, {}, technician);

                for (const item of order.items) {
                    const value = (spec.values || {})[item.test.code];

                    if (!value) continue;

                    await lab.enterResult(item.id, { value: value[0], flag: value[1], remarks: 'DEMO: fictional placeholder result, not medical data' }, technician);

                    if (spec.plan === 'VERIFIED') await lab.verifyResult(item.id, technician);
                }
            }

            count('lab orders', true);
        }

        // ---- Prescriptions and dispensing ---------------------------------------------
        const sales = {};

        for (const spec of fixtures.PRESCRIPTIONS) {
            let rx = await prisma.prescription.findUnique({ where: { prescriptionNumber: spec.number }, select: { id: true } });

            if (rx) {
                count('prescriptions', false);
            } else {
                const doctorUser = { id: actor.id, role: 'DOCTOR', employeeId: employeeIds[spec.doctor] };

                rx = await pharmacy.createPrescription(
                    doctorUser, 'ALL',
                    {
                        patientId: patientIds[spec.patient],
                        diagnosis: spec.diagnosis,
                        notes: 'Demonstration prescription (fictional).',
                        items: spec.items.map(([key, dosage, frequency, durationDays, quantity]) => ({ medicineId: medicineIds[key], dosage, frequency, durationDays, quantity }))
                    },
                    { prescriptionNumber: spec.number, issuedAt: at(spec.day, 11, 0) }
                );

                // Dispensing goes through the pharmacy service: first-expiry-first-out,
                // atomic stock decrement and a stock movement per batch.
                if (spec.plan === 'DISPENSE') await pharmacy.dispensePrescription(rx.id, { allowPartial: false }, { id: actor.id, role: 'PHARMACIST' });
                if (spec.plan === 'CANCELLED') await pharmacy.cancelPrescription(rx.id);

                count('prescriptions', true);
            }

            const sale = await prisma.pharmacySale.findFirst({ where: { prescriptionId: rx.id }, select: { id: true, saleNumber: true, total: true } });

            if (sale) sales[spec.number] = sale;
        }

        // ---- Invoices and payments -----------------------------------------------------
        for (const spec of fixtures.INVOICES) {
            let invoice = await prisma.invoice.findUnique({ where: { invoiceNumber: spec.number }, select: { id: true, issuedAt: true } });
            const issuedAt = at(spec.day, 12, 0);

            if (invoice) {
                count('invoices', false);
            } else {
                const lines = [];
                const appointment = appointments[spec.appt];
                const doctor = appointment
                    ? await prisma.doctorProfile.findUnique({ where: { employeeId: appointment.doctorId }, include: { employee: { select: { firstName: true, lastName: true } } } })
                    : null;

                if (appointment && doctor) {
                    lines.push({
                        category: 'CONSULTATION',
                        description: `Consultation with Dr. ${doctor.employee.firstName} ${doctor.employee.lastName} (${appointment.appointmentNumber}) [DEMO]`,
                        quantity: 1,
                        unitPrice: Number(doctor.consultationFee),
                        appointmentId: appointment.status === 'COMPLETED' ? appointment.id : null
                    });
                }

                for (const number of spec.labs) {
                    const order = await prisma.labOrder.findUnique({ where: { orderNumber: number }, include: { items: { include: { test: true } } } });

                    for (const item of order ? order.items.filter(entry => entry.status !== 'CANCELLED') : []) {
                        lines.push({ category: 'LABORATORY', description: `${item.test.name} (${number}) [DEMO]`, quantity: 1, unitPrice: Number(item.price), labOrderItemId: item.id });
                    }
                }

                for (const number of spec.rx) {
                    if (sales[number]) {
                        lines.push({ category: 'MEDICINE', description: `Pharmacy sale ${sales[number].saleNumber} [DEMO]`, quantity: 1, unitPrice: Number(sales[number].total), pharmacySaleId: sales[number].id });
                    }
                }

                const subtotal = lines.reduce((sum, line) => sum + toCents(line.unitPrice) * line.quantity, 0);

                invoice = await billing.createInvoice(
                    actor,
                    {
                        patientId: patientIds[spec.patient],
                        discount: spec.discount,
                        tax: fromCents(Math.round((subtotal * spec.taxPct) / 100)),
                        dueDate: new Date(issuedAt.getTime() + 14 * DAY),
                        lines
                    },
                    { invoiceNumber: spec.number, issuedAt }
                );
                count('invoices', true);
            }

            for (const [index, payment] of spec.pay.entries()) {
                if (await prisma.payment.findUnique({ where: { receiptNumber: payment.receipt }, select: { id: true } })) {
                    count('payments', false);
                    continue;
                }

                const current = await billing.getInvoice(invoice.id);
                const balance = toCents(current.total) - toCents(current.amountPaid);

                if (balance <= 0) continue; // already settled: never overpay

                const amount = payment.amount === 'FULL' ? fromCents(balance) : Math.min(payment.amount, fromCents(balance));
                const paidAt = new Date(Math.min(now.getTime(), issuedAt.getTime() + (index + 1) * 3600000));

                await billing.recordPayment(invoice.id, { amount, method: payment.method, reference: 'DEMO payment' }, actor, { receiptNumber: payment.receipt, paidAt });
                count('payments', true);
            }
        }

        // ---- Wards, admissions, insurance and documents (needs the newer migrations) ------
        const { seedHospitalData } = require('./demo-data-hospital');

        await seedHospitalData({
            prisma, actor, at, count, patientIds, employeeIds, dateOnly,
            services: {
                admissions: require('../../src/modules/admissions/admissions.service'),
                insurance: require('../../src/modules/insurance/insurance.service'),
                documents: require('../../src/modules/documents/documents.service')
            }
        });

        // ---- Report ---------------------------------------------------------------------
        console.log('Result (created / already present):');

        for (const [kind, value] of Object.entries(tally)) {
            console.log(`  ${kind.padEnd(16)} ${String(value.created).padStart(3)} / ${value.existing}`);
        }

        const created = Object.values(tally).reduce((sum, value) => sum + value.created, 0);

        console.log(`\nDone. ${created} new record group(s) written${created === 0 ? ' (the database already had all demonstration data)' : ''}.`);
    } finally {
        await require('../../src/config/database').$disconnect();
    }
}

main().catch(error => {
    console.error('\n[demo-seed] Failed:', error && error.message ? error.message : error);
    console.error('Nothing is rolled back across steps, but every step is safe to repeat: run the command again.');
    process.exit(1);
});
