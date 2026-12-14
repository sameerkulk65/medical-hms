const prisma = require('../../config/database');
const { canSeeRevenue } = require('../../utils/revenue-access');
const billingService = require('../billing/billing.service');
const { HttpError } = require('../../utils/http-error');
const { newNumber } = require('../../utils/numbers');
const { toCents, fromCents } = require('../../utils/parse');
const { patientScopeFilter } = require('../../utils/scope');
const { dayRangeInTimeZone } = require('../../utils/time');

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };
const REPORT_DELAY_MINUTES = 30;
const REPORT_DELAY_MS = REPORT_DELAY_MINUTES * 60 * 1000;

const orderInclude = {
    patient: { select: { id: true, uhid: true, firstName: true, lastName: true, gender: true, dateOfBirth: true } },
    orderedBy: { include: { employee: { select: { firstName: true, lastName: true } } } },
    items: {
        include: {
            test: { select: { id: true, code: true, name: true, unit: true, referenceRange: true, sampleType: true } },
            result: true,
            invoiceLines: {
                where: { invoice: { status: { not: 'CANCELLED' } } },
                include: { invoice: { select: { id: true, invoiceNumber: true, status: true, total: true, amountPaid: true, issuedAt: true } } },
                take: 1
            }
        }
    },
    samples: { orderBy: { collectedAt: 'asc' } }
};

async function syncElapsedLabStatuses() {
    if (
        typeof prisma.labOrder?.findMany !== 'function' ||
        typeof prisma.labOrder?.update !== 'function' ||
        typeof prisma.labOrderItem?.updateMany !== 'function'
    ) {
        return;
    }

    const cutoff = new Date(Date.now() - REPORT_DELAY_MS);
    const dueOrders = await prisma.labOrder.findMany({
        where: {
            status: { in: ['SAMPLE_COLLECTED', 'IN_PROCESSING'] },
            samples: { some: { collectedAt: { lte: cutoff } } }
        },
        select: {
            id: true,
            samples: { select: { collectedAt: true }, orderBy: { collectedAt: 'asc' }, take: 1 }
        },
        take: 100
    }).catch(() => []);

    for (const row of dueOrders) {
        const collectedAt = row.samples?.[0]?.collectedAt;
        if (!collectedAt) continue;

        const readyAt = new Date(new Date(collectedAt).getTime() + REPORT_DELAY_MS);
        await prisma.$transaction(async tx => {
            await tx.labOrderItem.updateMany({
                where: { orderId: row.id, status: { in: ['SAMPLE_COLLECTED', 'IN_PROCESSING'] } },
                data: { status: 'COMPLETED' }
            });
            await tx.labOrder.update({
                where: { id: row.id },
                data: { status: 'COMPLETED', completedAt: readyAt }
            });
        }, TX_OPTIONS).catch(() => {});
    }
}

function canViewLabBilling(user) {
    if (!Array.isArray(user?.permissions)) return true;

    return user.permissions.some(item => ['lab:process', 'billing:read', 'billing:create'].includes(item.key));
}

function presentOrder(order, { includeBilling = true } = {}) {
    const items = order.items.map(item => {
        const invoice = includeBilling ? (item.invoiceLines?.[0]?.invoice || null) : null;

        return {
            id: item.id,
            status: item.status,
            price: includeBilling ? item.price : null,
            test: item.test,
            invoiced: includeBilling ? Boolean(invoice) : false,
            invoice,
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
        };
    });

    const billableItems = includeBilling
        ? items.filter(item => item.status !== 'CANCELLED' && !item.invoiced && Number(item.price) > 0)
        : [];
    const invoicedList = includeBilling ? items.map(item => item.invoice).filter(Boolean) : [];
    const primaryInvoice = invoicedList.length > 0 ? invoicedList[0] : null;
    const totalAmountCents = includeBilling
        ? items.filter(item => item.status !== 'CANCELLED').reduce((sum, item) => sum + toCents(item.price), 0)
        : 0;
    const unbilledAmountCents = includeBilling
        ? billableItems.reduce((sum, item) => sum + toCents(item.price), 0)
        : 0;

    const activeItems = items.filter(item => item.status !== 'CANCELLED');
    const sampleCollectedAt = order.samples?.[0]?.collectedAt || null;
    const hasSample = Boolean(sampleCollectedAt) || ['SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED'].includes(order.status);
    const sampleStatus = order.status === 'CANCELLED'
        ? 'CANCELLED'
        : hasSample
            ? 'COLLECTED'
            : 'PENDING';

    const reportReadyAt = sampleCollectedAt
        ? new Date(new Date(sampleCollectedAt).getTime() + REPORT_DELAY_MS)
        : null;
    const now = Date.now();
    const remainingMinutes = reportReadyAt && now < reportReadyAt.getTime()
        ? Math.max(1, Math.ceil((reportReadyAt.getTime() - now) / 60000))
        : 0;

    const allVerified = activeItems.length > 0 && activeItems.every(item => item.result?.verified);
    const anyResult = activeItems.some(item => item.result);

    let reportStatus = 'AWAITING_SAMPLE';
    if (order.status === 'CANCELLED') {
        reportStatus = 'CANCELLED';
    } else if (allVerified) {
        reportStatus = 'VERIFIED';
    } else if (anyResult) {
        reportStatus = 'AVAILABLE';
    } else if (order.status === 'COMPLETED' || (reportReadyAt && now >= reportReadyAt.getTime())) {
        reportStatus = 'READY';
    } else if (hasSample) {
        reportStatus = 'PENDING_TIMER';
    }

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
        sampleStatus,
        sampleCollectedAt,
        reportReadyAt,
        remainingMinutes,
        reportReadyDelayMinutes: REPORT_DELAY_MINUTES,
        reportStatus,
        totalAmount: includeBilling ? fromCents(totalAmountCents) : null,
        unbilledCount: includeBilling ? billableItems.length : 0,
        unbilledAmount: includeBilling ? fromCents(unbilledAmountCents) : null,
        invoice: includeBilling ? primaryInvoice : null,
        items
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
            { name: { contains: search } },
            { code: { contains: search } }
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
    await syncElapsedLabStatuses();
    const where = { ...scopeWhere(user, scope) };
    const includeBilling = canViewLabBilling(user);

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

    return { data: rows.map(row => presentOrder(row, { includeBilling })), total };
}

async function getOrder(id, user, scope) {
    await syncElapsedLabStatuses();
    const includeBilling = canViewLabBilling(user);
    const order = await prisma.labOrder.findFirst({
        where: { id, ...scopeWhere(user, scope) },
        include: orderInclude
    });

    // Out-of-scope orders look the same as missing ones.
    if (!order) throw new HttpError(404, 'Lab order not found.');

    return presentOrder(order, { includeBilling });
}

// options (seed scripts only): orderNumber, orderedAt.
async function createOrder(user, scope, { patientId, priority, testIds, appointmentId }, options = {}) {
    const includeBilling = canViewLabBilling(user);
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

    return presentOrder(order, { includeBilling });
}

async function collectSample(id, { sampleType }, user) {
    return prisma.$transaction(async tx => {
        if (typeof tx.$executeRawUnsafe === 'function') {
            await tx.$executeRawUnsafe('UPDATE "lab_orders" SET "id" = "id" WHERE "id" = ?', id);
        }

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
    if (typeof prisma.$transaction === 'function') {
        return prisma.$transaction(async tx => {
            if (typeof tx.$executeRawUnsafe === 'function') {
                await tx.$executeRawUnsafe('UPDATE "lab_results" SET "orderItemId" = "orderItemId" WHERE "orderItemId" = ?', itemId);
            }

            const result = await tx.labResult.findUnique({ where: { orderItemId: itemId } });

            if (!result) throw new HttpError(404, 'There is no result to verify for this test.');
            if (result.verifiedAt) throw new HttpError(409, 'This result is already verified.');

            await tx.labResult.update({
                where: { orderItemId: itemId },
                data: { verifiedById: user.id, verifiedAt: new Date() }
            });

            return tx.labOrderItem.findUnique({ where: { id: itemId }, select: { orderId: true } });
        }, TX_OPTIONS);
    }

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

async function generateOrderInvoice(id, user, scope, { itemId, discount = 0, tax = 0 } = {}) {
    const order = await prisma.labOrder.findFirst({
        where: { id, ...scopeWhere(user, scope) },
        include: {
            items: {
                include: {
                    test: { select: { name: true } },
                    invoiceLines: {
                        where: { invoice: { status: { not: 'CANCELLED' } } },
                        select: { invoiceId: true }
                    }
                }
            }
        }
    });

    if (!order) throw new HttpError(404, 'Lab order not found.');
    if (order.status === 'CANCELLED') throw new HttpError(409, 'A cancelled lab order cannot be invoiced.');

    let targets = order.items.filter(item => item.status !== 'CANCELLED').map(item => ({ ...item, orderNumber: order.orderNumber }));

    if (itemId) {
        const one = targets.find(item => item.id === itemId);
        if (!one) throw new HttpError(404, 'Test item not found in this lab order.');
        targets = [one];
    } else if (typeof prisma.labOrderItem?.findMany === 'function') {
        const patientUnbilled = await prisma.labOrderItem.findMany({
            where: {
                order: { patientId: order.patientId, status: { not: 'CANCELLED' } },
                status: { not: 'CANCELLED' },
                invoiceLines: { none: { invoice: { status: { not: 'CANCELLED' } } } }
            },
            include: {
                test: { select: { name: true } },
                order: { select: { orderNumber: true } },
                invoiceLines: {
                    where: { invoice: { status: { not: 'CANCELLED' } } },
                    select: { invoiceId: true }
                }
            }
        }).catch(() => null);

        if (Array.isArray(patientUnbilled) && patientUnbilled.length > 0) {
            const seen = new Set();
            const merged = [];

            for (const row of [...targets, ...patientUnbilled.map(row => ({ ...row, orderNumber: row.order?.orderNumber || order.orderNumber }))]) {
                if (seen.has(row.id)) continue;
                seen.add(row.id);
                merged.push(row);
            }

            targets = merged;
        }
    }

    const unbilled = targets.filter(item => item.invoiceLines.length === 0 && toCents(item.price) > 0);

    if (unbilled.length === 0) {
        const existingId = targets.find(item => item.invoiceLines.length > 0)?.invoiceLines[0]?.invoiceId;
        if (existingId) {
            throw new HttpError(409, 'An invoice has already been generated for the selected test(s).');
        }
        throw new HttpError(400, 'Selected lab tests have zero chargeable amount.');
    }

    return billingService.createInvoice(user, {
        patientId: order.patientId,
        appointmentId: order.appointmentId || null,
        discount,
        tax,
        lines: unbilled.map(item => ({
            category: 'LABORATORY',
            description: `${item.test.name} (${item.orderNumber || order.orderNumber})`,
            quantity: 1,
            unitPrice: item.price,
            labOrderItemId: item.id
        }))
    });
}

async function getLabInvoice(invoiceId, user, scope) {
    const invoice = await billingService.getInvoice(invoiceId);
    const hasLabLine = invoice.lines.some(line => line.category === 'LABORATORY');

    if (!hasLabLine) {
        throw new HttpError(404, 'Laboratory invoice not found.');
    }

    if (scope !== 'ALL') {
        const allowed = await prisma.patient.findFirst({
            where: { id: invoice.patientId, ...patientScopeFilter(user, scope) },
            select: { id: true }
        });

        if (!allowed) throw new HttpError(404, 'Laboratory invoice not found.');
    }

    return invoice;
}

async function summary(user, scope) {
    await syncElapsedLabStatuses();
    const where = scopeWhere(user, scope);
    const showBilling = canViewLabBilling(user) && canSeeRevenue(user);
    const { start, end } = dayRangeInTimeZone();
    const labInvoiceWhere = {
        category: 'LABORATORY',
        invoice: { status: { not: 'CANCELLED' }, issuedAt: { gte: start, lt: end } },
        ...(scope === 'ALL' ? {} : { invoice: { status: { not: 'CANCELLED' }, issuedAt: { gte: start, lt: end }, patient: patientScopeFilter(user, scope) } })
    };

    const [rows, totalTests, verifiedReports, todayLines] = await Promise.all([
        prisma.labOrder.groupBy({ by: ['status'], where, _count: { _all: true } }),
        prisma.labTest.count({ where: { isActive: true } }),
        prisma.labResult.count({ where: { verifiedAt: { not: null }, orderItem: { order: where } } }),
        showBilling
            ? prisma.invoiceLine.findMany({ where: labInvoiceWhere, select: { amount: true, invoiceId: true } })
            : Promise.resolve([])
    ]);
    const counts = Object.fromEntries(rows.map(row => [row.status, row._count._all]));
    const revenueTodayCents = showBilling ? todayLines.reduce((sum, line) => sum + toCents(line.amount), 0) : 0;
    const invoicedTodayCount = showBilling ? todayLines.length : 0;

    return {
        totalTests,
        pendingOrders: (counts.ORDERED || 0) + (counts.SAMPLE_COLLECTED || 0) + (counts.IN_PROCESSING || 0),
        verifiedReports,
        revenueToday: showBilling ? fromCents(revenueTodayCents) : null,
        invoicedTodayCount,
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
    generateOrderInvoice,
    getLabInvoice,
    syncElapsedLabStatuses,
    summary
};
