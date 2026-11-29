const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { newNumber } = require('../../utils/numbers');
const { patientScopeFilter } = require('../../utils/scope');

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };

const orderInclude = {
    patient: { select: { id: true, uhid: true, firstName: true, lastName: true, gender: true, dateOfBirth: true } },
    orderedBy: { include: { employee: { select: { firstName: true, lastName: true } } } },
    items: {
        include: {
            test: { select: { id: true, code: true, name: true, unit: true, referenceRange: true, sampleType: true } },
            result: true
        }
    },
    samples: true
};

function presentOrder(order) {
    return {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        priority: order.priority,
        orderedAt: order.orderedAt,
        completedAt: order.completedAt,
        patient: order.patient,
        orderedBy: order.orderedBy
            ? `Dr. ${order.orderedBy.employee.firstName} ${order.orderedBy.employee.lastName}`
            : null,
        samples: order.samples,
        items: order.items.map(item => ({
            id: item.id,
            status: item.status,
            price: item.price,
            test: item.test,
            result: item.result
                ? {
                    value: item.result.value,
                    unit: item.result.unit,
                    referenceRange: item.result.referenceRange,
                    flag: item.result.flag,
                    remarks: item.result.remarks,
                    resultAt: item.result.resultAt,
                    verified: Boolean(item.result.verifiedAt),
                    verifiedAt: item.result.verifiedAt
                }
                : null
        }))
    };
}

function scopeWhere(user, scope) {
    if (scope === 'ALL') return {};

    return { patient: patientScopeFilter(user, scope) };
}

// ---- Catalogue -----------------------------------------------------------

async function listCategories() {
    return prisma.labTestCategory.findMany({ orderBy: { name: 'asc' } });
}

async function createCategory(name) {
    return prisma.labTestCategory.create({ data: { name } });
}

async function listTests({ search, categoryId, includeInactive }) {
    const where = {};

    if (!includeInactive) where.isActive = true;
    if (categoryId) where.categoryId = categoryId;
    if (search) {
        where.OR = [
            { name: { contains: search, mode: 'insensitive' } },
            { code: { contains: search, mode: 'insensitive' } }
        ];
    }

    return prisma.labTest.findMany({
        where,
        include: { category: true },
        orderBy: [{ name: 'asc' }],
        take: 500
    });
}

async function createTest(data) {
    return prisma.labTest.create({ data, include: { category: true } });
}

async function updateTest(id, data) {
    const existing = await prisma.labTest.findUnique({ where: { id }, select: { id: true } });

    if (!existing) throw new HttpError(404, 'Test not found.');

    return prisma.labTest.update({ where: { id }, data, include: { category: true } });
}

// ---- Orders --------------------------------------------------------------

async function listOrders({ status, priority, patientId, page, limit }, user, scope) {
    const where = { ...scopeWhere(user, scope) };

    if (status) where.status = status;
    if (priority) where.priority = priority;
    if (patientId) where.patientId = patientId;

    const [total, rows] = await Promise.all([
        prisma.labOrder.count({ where }),
        prisma.labOrder.findMany({
            where,
            include: orderInclude,
            orderBy: [{ orderedAt: 'desc' }],
            skip: (page - 1) * limit,
            take: limit
        })
    ]);

    return { data: rows.map(presentOrder), total };
}

async function getOrder(id, user, scope) {
    const order = await prisma.labOrder.findFirst({
        where: { id, ...scopeWhere(user, scope) },
        include: orderInclude
    });

    // Out-of-scope orders look the same as missing ones.
    if (!order) throw new HttpError(404, 'Lab order not found.');

    return presentOrder(order);
}

// options (seed scripts only): orderNumber, orderedAt.
async function createOrder(user, scope, { patientId, priority, testIds, appointmentId }, options = {}) {
    const patient = await prisma.patient.findFirst({
        where: { id: patientId, ...(scope === 'ALL' ? {} : patientScopeFilter(user, scope)) },
        select: { id: true }
    });

    if (!patient) throw new HttpError(404, 'Patient not found.');

    const uniqueIds = [...new Set(testIds)];
    const tests = await prisma.labTest.findMany({
        where: { id: { in: uniqueIds }, isActive: true }
    });

    if (tests.length !== uniqueIds.length) {
        throw new HttpError(400, 'One or more tests do not exist or are inactive.');
    }

    const doctor = user.employeeId
        ? await prisma.doctorProfile.findUnique({ where: { employeeId: user.employeeId }, select: { employeeId: true } })
        : null;

    const order = await prisma.labOrder.create({
        data: {
            orderNumber: options.orderNumber || newNumber('LAB'),
            ...(options.orderedAt ? { orderedAt: options.orderedAt } : {}),
            patientId,
            priority,
            appointmentId: appointmentId || null,
            orderedById: doctor ? doctor.employeeId : null,
            items: { create: tests.map(test => ({ testId: test.id, price: test.price })) }
        },
        include: orderInclude
    });

    return presentOrder(order);
}

async function collectSample(id, { sampleType }, user) {
    return prisma.$transaction(async tx => {
        const order = await tx.labOrder.findUnique({ where: { id }, include: { items: { include: { test: true } } } });

        if (!order) throw new HttpError(404, 'Lab order not found.');
        if (order.status !== 'ORDERED') {
            throw new HttpError(409, 'A sample can only be collected for an order that is still waiting for one.');
        }

        await tx.labSample.create({
            data: {
                orderId: id,
                barcode: newNumber('SMP'),
                sampleType: sampleType || order.items.find(item => item.test.sampleType)?.test.sampleType || 'Blood',
                collectedById: user.employeeId || null
            }
        });

        await tx.labOrderItem.updateMany({ where: { orderId: id, status: 'ORDERED' }, data: { status: 'SAMPLE_COLLECTED' } });
        await tx.labOrder.update({
            where: { id },
            data: { status: 'SAMPLE_COLLECTED', technicianId: user.employeeId || null }
        });

        return id;
    }, TX_OPTIONS);
}

async function enterResult(itemId, { value, unit, referenceRange, flag, remarks }, user) {
    return prisma.$transaction(async tx => {
        const item = await tx.labOrderItem.findUnique({
            where: { id: itemId },
            include: { order: true, test: true, result: true }
        });

        if (!item) throw new HttpError(404, 'Test item not found.');

        if (!['SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED'].includes(item.order.status) ||
            item.status === 'CANCELLED' || item.status === 'ORDERED') {
            throw new HttpError(409, 'Collect the sample before entering a result.');
        }

        if (item.result && item.result.verifiedAt) {
            throw new HttpError(409, 'This result has been verified and can no longer be changed.');
        }

        const data = {
            value,
            unit: unit || item.test.unit || null,
            referenceRange: referenceRange || item.test.referenceRange || null,
            flag,
            remarks: remarks || null,
            enteredById: user.id,
            resultAt: new Date()
        };

        await tx.labResult.upsert({
            where: { orderItemId: itemId },
            create: { orderItemId: itemId, ...data },
            update: data
        });

        await tx.labOrderItem.update({ where: { id: itemId }, data: { status: 'COMPLETED' } });

        const open = await tx.labOrderItem.count({
            where: { orderId: item.orderId, status: { notIn: ['COMPLETED', 'CANCELLED'] } }
        });

        await tx.labOrder.update({
            where: { id: item.orderId },
            data: open === 0
                ? { status: 'COMPLETED', completedAt: new Date() }
                : { status: 'IN_PROCESSING' }
        });

        return item.orderId;
    }, TX_OPTIONS);
}

async function verifyResult(itemId, user) {
    const result = await prisma.labResult.findUnique({ where: { orderItemId: itemId } });

    if (!result) throw new HttpError(404, 'There is no result to verify for this test.');
    if (result.verifiedAt) throw new HttpError(409, 'This result is already verified.');

    await prisma.labResult.update({
        where: { orderItemId: itemId },
        data: { verifiedById: user.id, verifiedAt: new Date() }
    });

    return prisma.labOrderItem.findUnique({ where: { id: itemId }, select: { orderId: true } });
}

async function cancelOrder(id) {
    return prisma.$transaction(async tx => {
        const order = await tx.labOrder.findUnique({ where: { id }, include: { items: { include: { result: true } } } });

        if (!order) throw new HttpError(404, 'Lab order not found.');
        if (!['ORDERED', 'SAMPLE_COLLECTED'].includes(order.status) || order.items.some(item => item.result)) {
            throw new HttpError(409, 'An order with results, or one already completed or cancelled, cannot be cancelled.');
        }

        await tx.labOrderItem.updateMany({ where: { orderId: id }, data: { status: 'CANCELLED' } });
        await tx.labOrder.update({ where: { id }, data: { status: 'CANCELLED' } });

        return id;
    }, TX_OPTIONS);
}

async function summary(user, scope) {
    const where = scopeWhere(user, scope);
    const [rows, totalTests, verifiedReports] = await Promise.all([
        prisma.labOrder.groupBy({ by: ['status'], where, _count: { _all: true } }),
        prisma.labTest.count({ where: { isActive: true } }),
        prisma.labResult.count({ where: { verifiedAt: { not: null }, orderItem: { order: where } } })
    ]);
    const counts = Object.fromEntries(rows.map(row => [row.status, row._count._all]));

    return {
        totalTests,
        pendingOrders: (counts.ORDERED || 0) + (counts.SAMPLE_COLLECTED || 0) + (counts.IN_PROCESSING || 0),
        verifiedReports,
        ordered: counts.ORDERED || 0,
        sampleCollected: counts.SAMPLE_COLLECTED || 0,
        inProcessing: counts.IN_PROCESSING || 0,
        completed: counts.COMPLETED || 0,
        cancelled: counts.CANCELLED || 0
    };
}

module.exports = {
    listCategories,
    createCategory,
    listTests,
    createTest,
    updateTest,
    listOrders,
    getOrder,
    createOrder,
    collectSample,
    enterResult,
    verifyResult,
    cancelOrder,
    summary
};
