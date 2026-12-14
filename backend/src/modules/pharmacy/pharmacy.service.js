const prisma = require('../../config/database');
const { canSeeRevenue } = require('../../utils/revenue-access');
const { HttpError } = require('../../utils/http-error');
const { newNumber } = require('../../utils/numbers');
const { patientScopeFilter } = require('../../utils/scope');
const { lockRow } = require('../../utils/locks');
const { dayRangeInTimeZone } = require('../../utils/time');

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };
const NEAR_EXPIRY_DAYS = 60;

function today() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function fullName(person) {
    return person ? `${person.firstName} ${person.lastName}` : null;
}

// ---- Medicines ---------------------------------------------------------

function defaultPackUnit(form) {
    if (form === 'TABLET' || form === 'CAPSULE') return 'Strip';
    if (form === 'SYRUP' || form === 'DROPS' || form === 'INJECTION' || form === 'IV_FLUID') return 'Box';
    return 'Pack';
}

function summariseMedicine(medicine) {
    const start = today();
    const nearLimit = new Date(start.getTime() + NEAR_EXPIRY_DAYS * 86400000);

    let stock = 0;
    let expired = 0;
    let nearExpiry = 0;

    for (const batch of medicine.batches) {
        if (batch.expiryDate < start) {
            expired += batch.quantity;
        } else {
            stock += batch.quantity;
            if (batch.expiryDate < nearLimit) nearExpiry += batch.quantity;
        }
    }

    const reorderLevel = medicine.reorderLevel;
    const packSize = Math.max(1, Number(medicine.packSize) || 1);
    const packUnit = medicine.packUnit || (packSize > 1 ? defaultPackUnit(medicine.form) : 'Unit');

    return {
        id: medicine.id,
        name: medicine.name,
        genericName: medicine.genericName,
        strength: medicine.strength,
        form: medicine.form,
        manufacturer: medicine.manufacturer,
        sellingPrice: medicine.sellingPrice,
        packSize,
        packUnit,
        bundleSellingPrice: Math.round(Number(medicine.sellingPrice || 0) * packSize * 100) / 100,
        reorderLevel,
        isActive: medicine.isActive,
        category: medicine.category ? { id: medicine.category.id, name: medicine.category.name } : null,
        stock,
        bundlesInStock: packSize > 1 ? Math.floor(stock / packSize) : stock,
        looseUnitsInStock: packSize > 1 ? stock % packSize : 0,
        // Earliest expiry among batches that still hold stock (shown in the list so near-expiry is visible).
        nearestExpiry: medicine.batches.filter(batch => batch.quantity > 0).reduce((first, batch) => (!first || batch.expiryDate < first ? batch.expiryDate : first), null),
        expiredQuantity: expired,
        nearExpiryQuantity: nearExpiry,
        stockStatus: stock === 0 ? 'OUT' : reorderLevel != null && stock <= reorderLevel ? 'LOW' : 'OK',
        batches: medicine.batches
            .filter(batch => batch.quantity > 0)
            .map(batch => ({
                id: batch.id,
                batchNumber: batch.batchNumber,
                expiryDate: batch.expiryDate,
                quantity: batch.quantity,
                expired: batch.expiryDate < start
            }))
    };
}

async function listMedicines({ search, status, categoryId, includeInactive, page, limit }) {
    const where = {};

    if (categoryId) where.categoryId = categoryId;

    if (!includeInactive) where.isActive = true;

    if (search) {
        where.OR = [
            { name: { contains: search } },
            { genericName: { contains: search } },
            { manufacturer: { contains: search } }
        ];
    }

    const rows = await prisma.medicine.findMany({
        where,
        include: {
            category: true,
            batches: { orderBy: { expiryDate: 'asc' } }
        },
        orderBy: [{ createdAt: 'desc' }, { name: 'asc' }],
        take: 2000
    });

    let items = rows.map(summariseMedicine);

    if (status === 'LOW') items = items.filter(item => item.stockStatus !== 'OK');
    if (status === 'OUT') items = items.filter(item => item.stockStatus === 'OUT');
    // Expiry alerts: batches that expire within the warning window, or already have.
    if (status === 'NEAR_EXPIRY') items = items.filter(item => item.nearExpiryQuantity > 0);
    if (status === 'EXPIRED') items = items.filter(item => item.expiredQuantity > 0);

    const total = items.length;

    return {
        data: items.slice((page - 1) * limit, page * limit),
        total
    };
}

async function stockSummary(user) {
    const { start, end } = dayRangeInTimeZone();
    const [rows, salesToday, itemsSoldToday] = await Promise.all([
        prisma.medicine.findMany({
            where: { isActive: true },
            include: { batches: true }
        }),
        prisma.pharmacySale?.aggregate
            ? prisma.pharmacySale.aggregate({
                where: { createdAt: { gte: start, lt: end } },
                _sum: { total: true },
                _count: { _all: true }
            })
            : Promise.resolve({ _sum: { total: 0 }, _count: { _all: 0 } }),
        prisma.pharmacySaleItem?.aggregate
            ? prisma.pharmacySaleItem.aggregate({
                where: { sale: { createdAt: { gte: start, lt: end } } },
                _sum: { quantity: true }
            })
            : Promise.resolve({ _sum: { quantity: 0 } })
    ]);

    const items = rows.map(summariseMedicine);

    return {
        medicines: items.length,
        lowStock: items.filter(item => item.stockStatus === 'LOW').length,
        outOfStock: items.filter(item => item.stockStatus === 'OUT').length,
        nearExpiryMedicines: items.filter(item => item.nearExpiryQuantity > 0).length,
        expiredUnits: items.reduce((sum, item) => sum + item.expiredQuantity, 0),
        nearExpiryUnits: items.reduce((sum, item) => sum + item.nearExpiryQuantity, 0),
        salesTodayCount: Number(salesToday?._count?._all || 0),
        unitsSoldToday: Number(itemsSoldToday?._sum?.quantity || 0),
        revenueToday: canSeeRevenue(user) ? Number(salesToday?._sum?.total || 0) : null
    };
}

async function listCategories() {
    return prisma.medicineCategory.findMany({ orderBy: { name: 'asc' } });
}

async function createCategory(name) {
    const trimmed = String(name || '').trim();
    const existing = await prisma.medicineCategory.findFirst({
        where: { name: trimmed }
    });

    if (existing) return existing;

    return prisma.medicineCategory.create({ data: { name: trimmed } });
}

async function renameCategory(id, name) {
    const existing = await prisma.medicineCategory.findUnique({ where: { id }, select: { id: true } });

    if (!existing) throw new HttpError(404, 'Category not found.');

    return prisma.medicineCategory.update({ where: { id }, data: { name } });
}

async function createMedicine(data) {
    return prisma.medicine.create({
        data,
        include: { category: true, batches: true }
    });
}

async function updateMedicine(id, data) {
    const existing = await prisma.medicine.findUnique({ where: { id }, select: { id: true } });

    if (!existing) throw new HttpError(404, 'Medicine not found.');

    return prisma.medicine.update({
        where: { id },
        data,
        include: { category: true, batches: true }
    });
}

// ---- Stock -------------------------------------------------------------

async function receiveStock(medicineId, { batchNumber, expiryDate, quantity, bundles, unitsPerBundle, purchasePrice = 0, pricePerBundle, supplierId }, user) {
    const medicine = await prisma.medicine.findUnique({
        where: { id: medicineId },
        select: { id: true, isActive: true, packSize: true, packUnit: true }
    });

    if (!medicine) throw new HttpError(404, 'Medicine not found.');
    if (!medicine.isActive) throw new HttpError(409, 'This medicine is inactive.');

    if (expiryDate <= today()) {
        throw new HttpError(400, 'Expiry date must be in the future.');
    }

    const pack = Math.max(1, Number(unitsPerBundle) || Number(medicine.packSize) || 1);
    const totalUnits = bundles != null ? Number(bundles) * pack : Number(quantity);

    if (!Number.isInteger(totalUnits) || totalUnits < 1 || totalUnits > 1000000) {
        throw new HttpError(400, 'Total received units must be between 1 and 1,000,000.');
    }

    const unitPurchasePrice = pricePerBundle != null && Number(pricePerBundle) >= 0
        ? Math.round((Number(pricePerBundle) / pack) * 100) / 100
        : Number(purchasePrice || 0);

    return prisma.$transaction(async tx => {
        const existing = await tx.medicineBatch.findUnique({
            where: { medicineId_batchNumber: { medicineId, batchNumber } }
        });

        if (existing && existing.expiryDate.getTime() !== expiryDate.getTime()) {
            throw new HttpError(409, 'This batch number already exists with a different expiry date.');
        }

        const batch = existing
            ? await tx.medicineBatch.update({
                where: { id: existing.id },
                data: { quantity: { increment: totalUnits } }
            })
            : await tx.medicineBatch.create({
                data: { medicineId, batchNumber, expiryDate, quantity: totalUnits, purchasePrice: unitPurchasePrice, supplierId: supplierId || null }
            });

        await tx.stockMovement.create({
            data: {
                itemType: 'MEDICINE_BATCH',
                medicineBatchId: batch.id,
                type: 'PURCHASE_IN',
                quantityChange: totalUnits,
                balanceAfter: batch.quantity,
                referenceType: 'MedicineBatch',
                referenceId: batch.id,
                reason: bundles != null ? `${bundles} × ${pack} units/bundle` : null,
                createdById: user.id
            }
        });

        return { ...batch, receivedUnits: totalUnits };
    }, TX_OPTIONS);
}

async function adjustStock(medicineId, { batchId, quantityChange, reason }, user) {
    return prisma.$transaction(async tx => {
        const batch = await tx.medicineBatch.findFirst({ where: { id: batchId, medicineId } });

        if (!batch) throw new HttpError(404, 'Batch not found for this medicine.');

        if (quantityChange < 0) {
            // Atomic guard: the row is only changed while enough stock remains.
            const changed = await tx.medicineBatch.updateMany({
                where: { id: batchId, quantity: { gte: -quantityChange } },
                data: { quantity: { increment: quantityChange } }
            });

            if (changed.count === 0) {
                throw new HttpError(409, 'Not enough stock in this batch for that adjustment.');
            }
        } else {
            await tx.medicineBatch.update({
                where: { id: batchId },
                data: { quantity: { increment: quantityChange } }
            });
        }

        const updated = await tx.medicineBatch.findUnique({ where: { id: batchId } });

        await tx.stockMovement.create({
            data: {
                itemType: 'MEDICINE_BATCH',
                medicineBatchId: batchId,
                type: batch.expiryDate < today() && quantityChange < 0 ? 'EXPIRED_WRITE_OFF' : 'ADJUSTMENT',
                quantityChange,
                balanceAfter: updated.quantity,
                referenceType: 'MedicineBatch',
                referenceId: batchId,
                reason,
                createdById: user.id
            }
        });

        return updated;
    }, TX_OPTIONS);
}

// ---- Prescriptions -----------------------------------------------------

const prescriptionInclude = {
    patient: { select: { id: true, uhid: true, firstName: true, lastName: true, gender: true, dateOfBirth: true, phone: true, allergies: true } },
    items: {
        include: {
            medicine: { select: { id: true, name: true, strength: true, form: true, sellingPrice: true, packSize: true, packUnit: true } },
            saleItems: { select: { quantity: true } }
        }
    }
};

function presentPrescription(row) {
    return {
        id: row.id,
        appointmentId: row.appointmentId || null,
        prescriptionNumber: row.prescriptionNumber,
        status: row.status,
        diagnosis: row.diagnosis,
        notes: row.notes,
        issuedAt: row.issuedAt,
        doctorName: row.doctorName,
        doctorRegNo: row.doctorRegNo,
        followUpDate: row.followUpDate,
        patient: row.patient,
        items: row.items.map(item => {
            const dispensed = item.saleItems.reduce((sum, sale) => sum + sale.quantity, 0);

            return {
                id: item.id,
                medicine: item.medicine,
                dosage: item.dosage,
                frequency: item.frequency,
                durationDays: item.durationDays,
                route: item.route,
                instructions: item.instructions,
                quantity: item.quantity,
                dispensed,
                remaining: Math.max(0, item.quantity - dispensed)
            };
        })
    };
}

async function listPrescriptions({ status, patientId, page, limit }, user, scope) {
    const where = {};

    if (status) where.status = status;
    if (patientId) where.patientId = patientId;

    if (scope !== 'ALL') {
        if (scope === 'OWN') {
            if (!user.employeeId) throw new HttpError(403, 'You cannot access prescriptions.');
            where.doctorId = user.employeeId;
        } else {
            where.patient = patientScopeFilter(user, scope);
        }
    }

    const [total, rows] = await Promise.all([
        prisma.prescription.count({ where }),
        prisma.prescription.findMany({
            where,
            include: prescriptionInclude,
            orderBy: { issuedAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        })
    ]);

    return { data: rows.map(presentPrescription), total };
}

// options (seed scripts only): prescriptionNumber, issuedAt.
async function createPrescription(user, scope, { patientId, diagnosis, notes, followUpDate, appointmentId, items }, options = {}) {
    if (!user.employeeId) {
        throw new HttpError(403, 'Only a doctor with a linked staff record can write prescriptions.');
    }

    const doctor = await prisma.doctorProfile.findUnique({
        where: { employeeId: user.employeeId },
        include: { employee: { select: { firstName: true, lastName: true } } }
    });

    if (!doctor) throw new HttpError(403, 'Only doctors can write prescriptions.');

    // Doctors may only prescribe for patients they treat (assigned, booked or admitted).
    const patient = await prisma.patient.findFirst({
        where: { id: patientId, ...(scope === 'ALL' ? {} : patientScopeFilter(user, 'ASSIGNED')) },
        select: { id: true }
    });

    if (!patient) throw new HttpError(404, 'Patient not found.');

    const medicineIds = [...new Set(items.map(item => item.medicineId))];
    const medicines = await prisma.medicine.findMany({
        where: { id: { in: medicineIds }, isActive: true },
        select: { id: true }
    });

    if (medicines.length !== medicineIds.length) {
        throw new HttpError(400, 'One or more medicines do not exist or are inactive.');
    }

    return prisma.prescription.create({
        data: {
            prescriptionNumber: options.prescriptionNumber || newNumber('RX'),
            ...(options.issuedAt ? { issuedAt: options.issuedAt } : {}),
            patientId,
            doctorId: doctor.employeeId,
            doctorName: `Dr. ${fullName(doctor.employee)}`,
            doctorRegNo: doctor.medicalRegistrationNumber,
            appointmentId: appointmentId || null,
            diagnosis: diagnosis || null,
            notes: notes || null,
            followUpDate: followUpDate || null,
            items: { create: items }
        },
        include: prescriptionInclude
    });
}

async function cancelPrescription(id, user = null, scope = 'ALL') {
    const where = { id };

    if (scope === 'OWN') {
        where.doctorId = user?.employeeId || '00000000-0000-0000-0000-000000000000';
    } else if (scope === 'ASSIGNED' && user) {
        where.patient = patientScopeFilter(user, 'ASSIGNED');
    } else if (scope !== 'ALL') {
        throw new HttpError(403, 'You cannot cancel this prescription.');
    }

    const rx = await prisma.prescription.findFirst({ where, include: { items: { include: { saleItems: true } } } });

    if (!rx) throw new HttpError(404, 'Prescription not found.');
    if (rx.status !== 'ISSUED') {
        throw new HttpError(409, 'Only a prescription that has not been dispensed can be cancelled.');
    }

    return prisma.prescription.update({ where: { id }, data: { status: 'CANCELLED' }, include: prescriptionInclude });
}

// First-expiry-first-out batch deduction for a single medicine inside a transaction.
async function deductBatchesFefo(tx, { medicineId, unitPrice, needed, prescriptionItemId = null, start, batchBalances }) {
    const batches = await tx.medicineBatch.findMany({
        where: { medicineId, quantity: { gt: 0 }, expiryDate: { gte: start } },
        orderBy: { expiryDate: 'asc' }
    });

    const saleItems = [];
    const movements = [];
    let remaining = needed;
    let totalCents = 0;

    for (const batch of batches) {
        if (remaining === 0) break;

        const available = batchBalances.has(batch.id) ? batchBalances.get(batch.id) : batch.quantity;
        const take = Math.min(available, remaining);

        if (take <= 0) continue;

        const changed = await tx.medicineBatch.updateMany({
            where: { id: batch.id, quantity: { gte: take } },
            data: { quantity: { decrement: take } }
        });

        if (changed.count === 0) continue; // someone else took it; try the next batch

        const balanceAfter = available - take;
        batchBalances.set(batch.id, balanceAfter);
        remaining -= take;
        saleItems.push({
            batchId: batch.id,
            prescriptionItemId,
            quantity: take,
            unitPrice
        });
        movements.push({ batchId: batch.id, quantity: take, balanceAfter });
        totalCents += Math.round(Number(unitPrice) * 100) * take;
    }

    return { saleItems, movements, missing: remaining, totalCents };
}

function presentSale(row) {
    const items = (row.items || []).map(item => ({
        id: item.id,
        batchId: item.batchId,
        batchNumber: item.batch?.batchNumber || null,
        expiryDate: item.batch?.expiryDate || null,
        medicine: item.batch?.medicine || null,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice || 0),
        lineTotal: Math.round(Number(item.unitPrice || 0) * Number(item.quantity || 0) * 100) / 100
    }));

    return {
        id: row.id,
        saleNumber: row.saleNumber,
        createdAt: row.createdAt,
        total: Number(row.total || 0),
        totalUnits: items.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
        patient: row.patient || null,
        prescription: row.prescription || null,
        soldBy: row.soldBy || null,
        items
    };
}

const saleInclude = {
    patient: { select: { id: true, uhid: true, firstName: true, lastName: true } },
    prescription: { select: { id: true, prescriptionNumber: true } },
    soldBy: { select: { id: true, displayName: true } },
    items: {
        include: {
            batch: {
                select: {
                    id: true,
                    batchNumber: true,
                    expiryDate: true,
                    medicine: { select: { id: true, name: true, strength: true, form: true, packSize: true, packUnit: true } }
                }
            }
        }
    }
};

async function listSales({ search, todayOnly, page, limit }) {
    const where = {};

    if (todayOnly) {
        const { start, end } = dayRangeInTimeZone();
        where.createdAt = { gte: start, lt: end };
    }

    if (search) {
        where.OR = [
            { saleNumber: { contains: search } },
            { patient: { uhid: { contains: search } } },
            { patient: { firstName: { contains: search } } },
            { patient: { lastName: { contains: search } } },
            { items: { some: { batch: { medicine: { name: { contains: search } } } } } }
        ];
    }

    const [total, rows] = await Promise.all([
        prisma.pharmacySale.count({ where }),
        prisma.pharmacySale.findMany({
            where,
            include: saleInclude,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        })
    ]);

    return { data: rows.map(presentSale), total };
}

// Direct counter / per-item pharmacy sale (without a prescription), FEFO and atomic.
async function recordSale({ patientId = null, note = null, items }, user) {
    return prisma.$transaction(async tx => {
        if (patientId) {
            const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true } });
            if (!patient) throw new HttpError(404, 'Patient not found.');
        }

        const medicineIds = [...new Set(items.map(item => item.medicineId))];
        const medicines = await tx.medicine.findMany({
            where: { id: { in: medicineIds } },
            select: { id: true, name: true, isActive: true, sellingPrice: true, packSize: true }
        });
        const byId = new Map(medicines.map(med => [med.id, med]));

        const start = today();
        const saleItems = [];
        const shortages = [];
        const movements = [];
        const batchBalances = new Map();
        let totalCents = 0;

        for (const item of items) {
            const medicine = byId.get(item.medicineId);
            if (!medicine) throw new HttpError(404, 'Medicine not found.');
            if (!medicine.isActive) throw new HttpError(409, `${medicine.name} is inactive and cannot be sold.`);

            const pack = Math.max(1, Number(medicine.packSize) || 1);
            const needed = item.bundles != null ? Number(item.bundles) * pack : Number(item.quantity);

            if (!Number.isInteger(needed) || needed < 1 || needed > 100000) {
                throw new HttpError(400, 'Quantity must be between 1 and 100,000 units.');
            }

            const deducted = await deductBatchesFefo(tx, {
                medicineId: medicine.id,
                unitPrice: medicine.sellingPrice,
                needed,
                prescriptionItemId: null,
                start,
                batchBalances
            });

            saleItems.push(...deducted.saleItems);
            movements.push(...deducted.movements);
            totalCents += deducted.totalCents;

            if (deducted.missing > 0) {
                shortages.push({
                    medicine: medicine.name,
                    requested: needed,
                    available: needed - deducted.missing,
                    missing: deducted.missing
                });
            }
        }

        if (shortages.length) {
            throw new HttpError(409, 'Not enough unexpired stock to complete this sale.', {
                details: { shortages }
            });
        }

        const sale = await tx.pharmacySale.create({
            data: {
                saleNumber: newNumber('SAL'),
                patientId: patientId || null,
                prescriptionId: null,
                soldById: user.id,
                total: totalCents / 100,
                items: { create: saleItems }
            },
            include: saleInclude
        });

        const movementReason = note ? `Counter sale: ${note}` : 'Counter sale';

        for (const move of movements) {
            await tx.stockMovement.create({
                data: {
                    itemType: 'MEDICINE_BATCH',
                    medicineBatchId: move.batchId,
                    type: 'DISPENSE_OUT',
                    quantityChange: -move.quantity,
                    balanceAfter: move.balanceAfter,
                    referenceType: 'PharmacySale',
                    referenceId: sale.id,
                    reason: movementReason,
                    createdById: user.id
                }
            });
        }

        return presentSale(sale);
    }, TX_OPTIONS);
}

// First-expiry-first-out dispensing, atomic. Fails as a whole (nothing is
// dispensed) unless allowPartial is set.
async function dispensePrescription(id, { allowPartial }, user) {
    return prisma.$transaction(async tx => {
        if (typeof tx.$executeRawUnsafe === 'function') {
            await lockRow(tx, 'prescriptions', id);
        }

        const rx = await tx.prescription.findUnique({
            where: { id },
            include: { items: { include: { medicine: true, saleItems: true } } }
        });

        if (!rx) throw new HttpError(404, 'Prescription not found.');

        if (!['ISSUED', 'PARTIALLY_DISPENSED'].includes(rx.status)) {
            throw new HttpError(409, `This prescription is ${rx.status.toLowerCase().replace(/_/g, ' ')} and cannot be dispensed.`);
        }

        const start = today();
        const saleItems = [];
        const shortages = [];
        const movements = [];
        const batchBalances = new Map();
        let totalCents = 0;

        for (const item of rx.items) {
            const already = item.saleItems.reduce((sum, sale) => sum + sale.quantity, 0);
            const needed = item.quantity - already;

            if (needed <= 0) continue;

            const deducted = await deductBatchesFefo(tx, {
                medicineId: item.medicineId,
                unitPrice: item.medicine.sellingPrice,
                needed,
                prescriptionItemId: item.id,
                start,
                batchBalances
            });

            saleItems.push(...deducted.saleItems);
            movements.push(...deducted.movements);
            totalCents += deducted.totalCents;

            if (deducted.missing > 0) {
                shortages.push({ medicine: item.medicine.name, missing: deducted.missing });
            }
        }

        if (shortages.length && (!allowPartial || saleItems.length === 0)) {
            throw new HttpError(409, 'Not enough unexpired stock to dispense this prescription.', {
                details: { shortages }
            });
        }

        const sale = await tx.pharmacySale.create({
            data: {
                saleNumber: newNumber('SAL'),
                patientId: rx.patientId,
                prescriptionId: rx.id,
                soldById: user.id,
                total: totalCents / 100,
                items: { create: saleItems }
            },
            include: { items: true }
        });

        for (const move of movements) {
            await tx.stockMovement.create({
                data: {
                    itemType: 'MEDICINE_BATCH',
                    medicineBatchId: move.batchId,
                    type: 'DISPENSE_OUT',
                    quantityChange: -move.quantity,
                    balanceAfter: move.balanceAfter,
                    referenceType: 'PharmacySale',
                    referenceId: sale.id,
                    createdById: user.id
                }
            });
        }

        await tx.prescription.update({
            where: { id },
            data: { status: shortages.length ? 'PARTIALLY_DISPENSED' : 'DISPENSED' }
        });

        return { sale, shortages };
    }, TX_OPTIONS);
}

module.exports = {
    listMedicines,
    stockSummary,
    listCategories,
    createCategory,
    renameCategory,
    createMedicine,
    updateMedicine,
    receiveStock,
    adjustStock,
    listSales,
    recordSale,
    listPrescriptions,
    createPrescription,
    cancelPrescription,
    dispensePrescription,
    summariseMedicine
};
