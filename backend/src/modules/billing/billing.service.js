const prisma = require('../../config/database');
const followUpWindow = require('../appointments/followup-window');
const { canSeeRevenue } = require('../../utils/revenue-access');
const { HttpError } = require('../../utils/http-error');
const { newNumber } = require('../../utils/numbers');
const { toCents, fromCents } = require('../../utils/parse');
const { lockRow } = require('../../utils/locks');

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };

const doctorBrief = {
    select: {
        specialization: true,
        medicalRegistrationNumber: true,
        employee: { select: { firstName: true, lastName: true, department: { select: { name: true } } } }
    }
};

const invoiceInclude = {
    patient: { select: { id: true, uhid: true, firstName: true, lastName: true, gender: true, dateOfBirth: true, phone: true, email: true, address: true } },
    appointment: {
        select: {
            id: true,
            appointmentNumber: true,
            scheduledStart: true,
            department: { select: { name: true } },
            doctor: doctorBrief
        }
    },
    admission: {
        select: {
            id: true,
            admissionNumber: true,
            admittedAt: true,
            dischargedAt: true,
            admittingDoctor: doctorBrief,
            bedAllocations: {
                select: { bed: { select: { bedNumber: true, roomNumber: true, ward: { select: { name: true } } } } },
                orderBy: { fromAt: 'desc' },
                take: 1
            }
        }
    },
    lines: {
        orderBy: { id: 'asc' },
        include: {
            appointment: {
                select: {
                    id: true,
                    appointmentNumber: true,
                    scheduledStart: true,
                    department: { select: { name: true } },
                    doctor: doctorBrief
                }
            },
            labOrderItem: {
                select: {
                    order: {
                        select: {
                            orderNumber: true,
                            orderedBy: doctorBrief
                        }
                    }
                }
            }
        }
    },
    payments: { orderBy: { paidAt: 'asc' } }
};

function formatDoctorProfile(doctor, fallbackDept) {
    if (!doctor?.employee) return null;

    return {
        name: `Dr. ${doctor.employee.firstName} ${doctor.employee.lastName}`,
        specialization: doctor.specialization || null,
        department: fallbackDept || doctor.employee.department?.name || null,
        regNo: doctor.medicalRegistrationNumber || null
    };
}

function presentInvoice(invoice, extraContext = {}) {
    const total = toCents(invoice.total);
    const paid = toCents(invoice.amountPaid);

    const lineAppt = invoice.lines?.find(line => line.appointment?.doctor)?.appointment || null;
    const lineLabDoctor = invoice.lines?.find(line => line.labOrderItem?.order?.orderedBy)?.labOrderItem?.order?.orderedBy || null;
    const admission = invoice.admission || extraContext.admission || null;
    const appointment = invoice.appointment || lineAppt || extraContext.appointment || null;

    const consultingDoctor = formatDoctorProfile(
        appointment?.doctor || admission?.admittingDoctor || lineLabDoctor,
        appointment?.department?.name
    );

    const bedObj = admission?.bedAllocations?.[0]?.bed;
    const wardBed = bedObj
        ? `${bedObj.ward?.name || ''}${bedObj.roomNumber ? ` - Room ${bedObj.roomNumber}` : ''}${bedObj.bedNumber ? ` · Bed ${bedObj.bedNumber}` : ''}`.trim()
        : null;

    return {
        ...invoice,
        balance: fromCents(total - paid),
        consultingDoctor,
        wardBed,
        admissionSummary: admission ? {
            admissionNumber: admission.admissionNumber,
            admittedAt: admission.admittedAt,
            dischargedAt: admission.dischargedAt
        } : null
    };
}

async function resolveExtraContext(invoice) {
    if (!invoice || (invoice.appointment?.doctor && invoice.admission)) return {};

    const lineHasDoctor = invoice.lines?.some(line => line.appointment?.doctor || line.labOrderItem?.order?.orderedBy);

    const [admission, appointment] = await Promise.all([
        !invoice.admission && prisma.admission?.findFirst
            ? prisma.admission.findFirst({
                where: { patientId: invoice.patientId },
                select: invoiceInclude.admission.select,
                orderBy: { admittedAt: 'desc' }
            }).catch(() => null)
            : Promise.resolve(null),
        !invoice.appointment && !lineHasDoctor && prisma.appointment?.findFirst
            ? prisma.appointment.findFirst({
                where: { patientId: invoice.patientId, status: { not: 'CANCELLED' } },
                select: invoiceInclude.appointment.select,
                orderBy: { scheduledStart: 'desc' }
            }).catch(() => null)
            : Promise.resolve(null)
    ]);

    return { admission, appointment };
}

// ---- Invoices ------------------------------------------------------------

async function listInvoices({ status, patientId, search, page, limit }) {
    const where = {};

    if (status) where.status = status;
    if (patientId) where.patientId = patientId;
    if (search) {
        where.OR = [
            { invoiceNumber: { contains: search } },
            { patient: { uhid: { contains: search } } },
            { patient: { firstName: { contains: search } } },
            { patient: { lastName: { contains: search } } }
        ];
    }

    const [total, rows] = await Promise.all([
        prisma.invoice.count({ where }),
        prisma.invoice.findMany({
            where,
            include: { patient: invoiceInclude.patient },
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        })
    ]);

    return { data: rows.map(row => presentInvoice(row)), total };
}

async function getInvoice(id) {
    const invoice = await prisma.invoice.findUnique({ where: { id }, include: invoiceInclude });

    if (!invoice) throw new HttpError(404, 'Invoice not found.');

    return presentInvoice(invoice, await resolveExtraContext(invoice));
}

// Charges that have not been invoiced yet for a patient, so an invoice can be
// built from real consultations, lab tests and pharmacy sales.
async function billableItems(patientId) {
    const notInvoiced = { none: { invoice: { status: { not: 'CANCELLED' } } } };

    const [appointments, labItems, sales] = await Promise.all([
        prisma.appointment.findMany({
            where: { patientId, status: { in: ['COMPLETED', 'IN_CONSULTATION', 'CHECKED_IN'] }, invoiceLines: notInvoiced },
            include: {
                doctor: { select: { consultationFee: true, employee: { select: { firstName: true, lastName: true } } } }
            },
            orderBy: { scheduledStart: 'desc' },
            take: 50
        }),
        prisma.labOrderItem.findMany({
            where: { order: { patientId }, status: { not: 'CANCELLED' }, invoiceLines: notInvoiced },
            include: { test: { select: { name: true } }, order: { select: { orderNumber: true } } },
            take: 100
        }),
        prisma.pharmacySale.findMany({
            where: { patientId, invoiceLines: notInvoiced },
            orderBy: { createdAt: 'desc' },
            take: 50
        })
    ]);

    // A visit inside the free follow-up period of an earlier paid consultation with the same doctor costs nothing.
    const windows = await followUpWindow.classifyAppointments(patientId, appointments.map(item => item.id));

    return {
        appointments: appointments.map(item => {
            const window = windows.get(item.id);
            const free = Boolean(window?.free);
            const doctor = `Dr. ${item.doctor.employee.firstName} ${item.doctor.employee.lastName}`;

            return {
                appointmentId: item.id,
                category: 'CONSULTATION',
                description: free
                    ? `Free follow-up with ${doctor} (${item.appointmentNumber}), within ${window.freeDays} days of the visit on ${window.startedOn}`
                    : `Consultation with ${doctor} (${item.appointmentNumber})`,
                quantity: 1,
                unitPrice: free ? 0 : item.doctor.consultationFee,
                freeFollowUp: free
            };
        }),
        labTests: labItems.map(item => ({
            labOrderItemId: item.id,
            category: 'LABORATORY',
            description: `${item.test.name} (${item.order.orderNumber})`,
            quantity: 1,
            unitPrice: item.price
        })),
        pharmacySales: sales.map(item => ({
            pharmacySaleId: item.id,
            category: 'MEDICINE',
            description: `Pharmacy sale ${item.saleNumber}`,
            quantity: 1,
            unitPrice: item.total
        }))
    };
}

// options (seed scripts only): invoiceNumber, issuedAt. Normal requests omit them.
async function createInvoice(user, { patientId, appointmentId, dueDate, discount, tax, lines }, options = {}) {
    const runTx = fn => (typeof prisma.$transaction === 'function' ? prisma.$transaction(fn, TX_OPTIONS) : fn(prisma));

    const invoice = await runTx(async tx => {
        if (typeof tx.$executeRawUnsafe === 'function') {
            await lockRow(tx, 'patients', patientId);
        }

        const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true } });

        if (!patient) throw new HttpError(404, 'Patient not found.');

        if (appointmentId) {
            const linkedAppt = await tx.appointment.findFirst({ where: { id: appointmentId, patientId }, select: { id: true } });

            if (!linkedAppt) throw new HttpError(400, 'Linked appointment does not belong to this patient.');
        }

        // Every linked charge must belong to this patient and not be billed already.
        for (const line of lines) {
            const sources = [line.appointmentId, line.labOrderItemId, line.pharmacySaleId].filter(Boolean);

            if (sources.length > 1) {
                throw new HttpError(400, 'A line can be linked to only one source.');
            }

            const checks = [
                [line.appointmentId, () => tx.appointment.findFirst({ where: { id: line.appointmentId, patientId }, select: { id: true } }), { appointmentId: line.appointmentId }],
                [line.labOrderItemId, () => tx.labOrderItem.findFirst({ where: { id: line.labOrderItemId, order: { patientId } }, select: { id: true } }), { labOrderItemId: line.labOrderItemId }],
                [line.pharmacySaleId, () => tx.pharmacySale.findFirst({ where: { id: line.pharmacySaleId, patientId }, select: { id: true } }), { pharmacySaleId: line.pharmacySaleId }]
            ];

            for (const [sourceId, find, key] of checks) {
                if (!sourceId) continue;

                if (!(await find())) {
                    throw new HttpError(400, 'A linked charge does not belong to this patient.');
                }

                const billed = await tx.invoiceLine.findFirst({
                    where: { ...key, invoice: { status: { not: 'CANCELLED' } } },
                    select: { id: true }
                });

                if (billed) throw new HttpError(409, 'A linked charge has already been invoiced.');
            }
        }

        const lineData = lines.map(line => ({
            category: line.category,
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            amount: fromCents(toCents(line.unitPrice) * line.quantity),
            appointmentId: line.appointmentId || null,
            labOrderItemId: line.labOrderItemId || null,
            pharmacySaleId: line.pharmacySaleId || null
        }));

        const subtotal = lineData.reduce((sum, line) => sum + toCents(line.amount), 0);
        const discountCents = toCents(discount);
        const taxCents = toCents(tax);
        const totalCents = subtotal - discountCents + taxCents;

        if (subtotal <= 0) throw new HttpError(400, 'An invoice needs at least one chargeable line.');
        if (discountCents > subtotal) throw new HttpError(400, 'Discount cannot exceed the subtotal.');
        if (totalCents <= 0) throw new HttpError(400, 'The invoice total must be greater than zero.');

        return tx.invoice.create({
            data: {
                invoiceNumber: options.invoiceNumber || newNumber('INV'),
                patientId,
                appointmentId: appointmentId || null,
                status: 'ISSUED',
                issuedAt: options.issuedAt || new Date(),
                ...(options.issuedAt ? { createdAt: options.issuedAt } : {}),
                dueDate: dueDate || null,
                subtotal: fromCents(subtotal),
                discount: fromCents(discountCents),
                tax: fromCents(taxCents),
                total: fromCents(totalCents),
                createdById: user.id,
                lines: { create: lineData }
            },
            include: invoiceInclude
        });
    });

    return presentInvoice(invoice, await resolveExtraContext(invoice));
}

// Records a payment inside a transaction the caller already holds (used by
// recordPayment and by insurance settlements). Locks the invoice, refuses a payment
// larger than the outstanding balance, updates the paid amount and status.
// options (seed scripts only): receiptNumber, paidAt.
async function applyPayment(tx, invoiceId, { amount, method, reference }, user, options = {}) {
    // Serialise payments on this invoice so two clerks cannot overpay it.
    await lockRow(tx, 'invoices', invoiceId);

    const invoice = await tx.invoice.findUnique({ where: { id: invoiceId } });

    if (!invoice) throw new HttpError(404, 'Invoice not found.');

    if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status)) {
        throw new HttpError(409, `A payment cannot be recorded on a ${invoice.status.toLowerCase().replace(/_/g, ' ')} invoice.`);
    }

    const balance = toCents(invoice.total) - toCents(invoice.amountPaid);
    const cents = toCents(amount);

    if (cents <= 0) throw new HttpError(400, 'Payment must be greater than zero.');
    if (cents > balance) {
        throw new HttpError(409, `Payment exceeds the outstanding balance of ${fromCents(balance).toFixed(2)}.`);
    }

    const paidAfter = toCents(invoice.amountPaid) + cents;
    const payment = await tx.payment.create({
        data: {
            receiptNumber: options.receiptNumber || newNumber('RCT'),
            ...(options.paidAt ? { paidAt: options.paidAt } : {}),
            invoiceId,
            amount: fromCents(cents),
            method,
            reference: reference || null,
            receivedById: user.id
        }
    });

    await tx.invoice.update({
        where: { id: invoiceId },
        data: {
            amountPaid: fromCents(paidAfter),
            status: paidAfter === toCents(invoice.total) ? 'PAID' : 'PARTIALLY_PAID'
        }
    });

    return payment;
}

async function recordPayment(invoiceId, payment, user, options = {}) {
    return prisma.$transaction(tx => applyPayment(tx, invoiceId, payment, user, options), TX_OPTIONS);
}

async function cancelInvoice(id, reason) {
    return prisma.$transaction(async tx => {
        await lockRow(tx, 'invoices', id);

        const invoice = await tx.invoice.findUnique({ where: { id }, include: { payments: true } });

        if (!invoice) throw new HttpError(404, 'Invoice not found.');
        if (invoice.status === 'CANCELLED') throw new HttpError(409, 'Invoice is already cancelled.');
        if (invoice.payments.some(payment => payment.status === 'COMPLETED') || toCents(invoice.amountPaid) > 0) {
            throw new HttpError(409, 'An invoice with payments cannot be cancelled. Refund the payments first.');
        }

        return tx.invoice.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason } });
    }, TX_OPTIONS);
}

async function summary(user) {
    const [byStatus, today, revenue] = await Promise.all([
        prisma.invoice.groupBy({
            by: ['status'],
            where: { status: { not: 'CANCELLED' } },
            _sum: { total: true, amountPaid: true },
            _count: { _all: true }
        }),
        prisma.payment.aggregate({
            where: { status: 'COMPLETED', paidAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } },
            _sum: { amount: true }
        }),
        prisma.payment.aggregate({ where: { status: 'COMPLETED' }, _sum: { amount: true } })
    ]);

    let billed = 0;
    let collected = 0;
    const counts = {};

    for (const row of byStatus) {
        billed += toCents(row._sum.total || 0);
        collected += toCents(row._sum.amountPaid || 0);
        counts[row.status] = row._count._all;
    }

    const invoiceCount = Object.values(counts).reduce((sum, value) => sum + value, 0);

    // Money totals are for the hospital head only; everyone else gets the invoice counts.
    const showMoney = canSeeRevenue(user);

    return {
        totalInvoices: invoiceCount,
        paidInvoices: counts.PAID || 0,
        pendingInvoices: (counts.ISSUED || 0) + (counts.PARTIALLY_PAID || 0),
        totalRevenue: showMoney ? Number(revenue._sum.amount || 0) : null,
        billed: showMoney ? fromCents(billed) : null,
        collected: showMoney ? fromCents(collected) : null,
        outstanding: showMoney ? fromCents(billed - collected) : null,
        collectedToday: showMoney ? Number(today._sum.amount || 0) : null,
        revenueVisible: showMoney,
        counts: {
            DRAFT: counts.DRAFT || 0,
            ISSUED: counts.ISSUED || 0,
            PARTIALLY_PAID: counts.PARTIALLY_PAID || 0,
            PAID: counts.PAID || 0
        }
    };
}

module.exports = {
    applyPayment,
    listInvoices,
    getInvoice,
    billableItems,
    createInvoice,
    recordPayment,
    cancelInvoice,
    summary
};
