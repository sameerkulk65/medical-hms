const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const UID = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

function makeUser(role, permissions, extra = {}) {
    return {
        id: UID(1), email: 'u@example.com', displayName: 'Test User', isActive: true, tokenVersion: 0,
        mustChangePassword: false, employeeId: null, employee: null,
        role: { key: role, permissions: permissions.map(([key, scope]) => ({ scope: scope || 'ALL', permission: { key } })) },
        ...extra
    };
}

async function boot(user, fake) {
    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async () => {} },
        ...fake
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
        subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
    });
    const call = (method, path, body) => fetch(`${server.base}/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    return { server, call };
}

// ---- Billing ---------------------------------------------------------------

test('billing: a user without billing:create cannot issue an invoice', async () => {
    const { server, call } = await boot(makeUser('X', [['billing:read']]), {});
    try {
        const res = await call('POST', '/billing/invoices', { patientId: UID(2), lines: [{ category: 'OTHER', description: 'x', unitPrice: 1 }] });
        assert.equal(res.status, 403);
    } finally { await server.close(); }
});

test('billing: invoice totals are computed on the server from the lines', async () => {
    let created = null;
    const { server, call } = await boot(makeUser('ACC', [['billing:create']]), {
        patient: { findUnique: async () => ({ id: UID(2) }) },
        invoice: { create: async ({ data }) => { created = data; return { id: UID(3), ...data, lines: [], payments: [], amountPaid: 0, patient: {} }; } }
    });
    try {
        const res = await call('POST', '/billing/invoices', {
            patientId: UID(2), discount: 10, tax: 5, total: 1,
            lines: [
                { category: 'CONSULTATION', description: 'A', quantity: 2, unitPrice: 100.5 },
                { category: 'OTHER', description: 'B', quantity: 1, unitPrice: 50 }
            ]
        });
        assert.equal(res.status, 201);
        assert.equal(Number(created.subtotal), 251);
        assert.equal(Number(created.total), 246); // 251 - 10 + 5; a client-sent total is ignored
        assert.equal(created.status, 'ISSUED');
    } finally { await server.close(); }
});

test('billing: discount larger than the subtotal is rejected', async () => {
    const { server, call } = await boot(makeUser('ACC', [['billing:create']]), {
        patient: { findUnique: async () => ({ id: UID(2) }) }
    });
    try {
        const res = await call('POST', '/billing/invoices', {
            patientId: UID(2), discount: 500, lines: [{ category: 'OTHER', description: 'B', unitPrice: 50 }]
        });
        assert.equal(res.status, 400);
    } finally { await server.close(); }
});

test('billing: partial then full payment; overpayment is refused', async () => {
    const invoice = { id: UID(4), status: 'ISSUED', total: 100, amountPaid: 0, lines: [], payments: [], patient: {} };
    const payments = [];
    const fake = {
        $executeRawUnsafe: async () => 0, // write locks (utils/locks.js)
        $transaction: async fn => fn(fake),
        invoice: {
            findUnique: async () => ({ ...invoice }),
            update: async ({ data }) => { Object.assign(invoice, data); return invoice; }
        },
        payment: { create: async ({ data }) => { payments.push(data); return { id: UID(5), ...data }; } }
    };
    const { server, call } = await boot(makeUser('ACC', [['billing:payment']]), fake);
    try {
        let res = await call('POST', `/billing/invoices/${invoice.id}/payments`, { amount: 40, method: 'CASH' });
        assert.equal(res.status, 201);
        assert.equal(invoice.status, 'PARTIALLY_PAID');
        assert.equal(Number(invoice.amountPaid), 40);

        res = await call('POST', `/billing/invoices/${invoice.id}/payments`, { amount: 70, method: 'CASH' });
        assert.equal(res.status, 409);
        assert.equal(payments.length, 1);

        res = await call('POST', `/billing/invoices/${invoice.id}/payments`, { amount: 60, method: 'UPI' });
        assert.equal(res.status, 201);
        assert.equal(invoice.status, 'PAID');

        res = await call('POST', `/billing/invoices/${invoice.id}/payments`, { amount: 1, method: 'CASH' });
        assert.equal(res.status, 409); // already paid
    } finally { await server.close(); }
});

test('billing: an invoice with payments cannot be cancelled', async () => {
    const fake = {
        $executeRawUnsafe: async () => 0, // write locks (utils/locks.js)
        $transaction: async fn => fn(fake),
        invoice: { findUnique: async () => ({ id: UID(4), status: 'PARTIALLY_PAID', amountPaid: 10, payments: [{ status: 'COMPLETED' }] }) }
    };
    const { server, call } = await boot(makeUser('ACC', [['billing:refund_approve']]), fake);
    try {
        const res = await call('POST', `/billing/invoices/${UID(4)}/cancel`, { reason: 'Entered in error' });
        assert.equal(res.status, 409);
    } finally { await server.close(); }
});

// ---- Pharmacy -----------------------------------------------------------------

function dispenseFake({ batches, quantity }) {
    const state = { updates: [], movements: [], rxStatus: null, sale: null };
    const fake = {
        $transaction: async fn => fn(fake),
        prescription: {
            findUnique: async () => ({
                id: UID(6), status: 'ISSUED', patientId: UID(2),
                items: [{ id: UID(7), medicineId: UID(8), quantity, saleItems: [], medicine: { name: 'Paracetamol', sellingPrice: 2.5 } }]
            }),
            update: async ({ data }) => { state.rxStatus = data.status; }
        },
        medicineBatch: {
            findMany: async () => batches.filter(b => b.quantity > 0).sort((a, b) => a.expiryDate - b.expiryDate),
            updateMany: async ({ where, data }) => {
                const batch = batches.find(b => b.id === where.id);
                const take = data.quantity.decrement;
                if (batch.quantity < take) return { count: 0 };
                batch.quantity -= take;
                state.updates.push([batch.id, take]);
                return { count: 1 };
            },
            findUnique: async ({ where }) => batches.find(b => b.id === where.id)
        },
        pharmacySale: { create: async ({ data }) => { state.sale = data; return { id: UID(9), ...data, items: data.items.create }; } },
        stockMovement: { create: async ({ data }) => { state.movements.push(data); } }
    };
    return { fake, state };
}

const future = days => new Date(Date.now() + days * 86400000);

test('pharmacy: dispensing uses the earliest-expiring batch first and records movements', async () => {
    const batches = [
        { id: UID(1), quantity: 20, expiryDate: future(300) },
        { id: UID(2), quantity: 4, expiryDate: future(30) }
    ];
    const { fake, state } = dispenseFake({ batches, quantity: 10 });
    const { server, call } = await boot(makeUser('PH', [['pharmacy:dispense']]), fake);
    try {
        const res = await call('POST', `/pharmacy/prescriptions/${UID(6)}/dispense`, {});
        assert.equal(res.status, 201);
        assert.deepEqual(state.updates, [[UID(2), 4], [UID(1), 6]]);
        assert.equal(state.rxStatus, 'DISPENSED');
        assert.equal(Number(state.sale.total), 25);
        assert.equal(state.movements.length, 2);
        assert.ok(state.movements.every(m => m.type === 'DISPENSE_OUT' && m.quantityChange < 0));
    } finally { await server.close(); }
});

test('pharmacy: expired stock is never dispensed; shortage returns 409 unless partial is allowed', async () => {
    const make = () => dispenseFake({
        batches: [{ id: UID(1), quantity: 3, expiryDate: future(10) }],
        quantity: 10
    });

    let { fake } = make();
    let ctx = await boot(makeUser('PH', [['pharmacy:dispense']]), fake);
    try {
        const res = await ctx.call('POST', `/pharmacy/prescriptions/${UID(6)}/dispense`, {});
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.errors.shortages[0].missing, 7);
    } finally { await ctx.server.close(); }

    const second = make();
    ctx = await boot(makeUser('PH', [['pharmacy:dispense']]), second.fake);
    try {
        const res = await ctx.call('POST', `/pharmacy/prescriptions/${UID(6)}/dispense`, { allowPartial: true });
        assert.equal(res.status, 201);
        assert.equal(second.state.rxStatus, 'PARTIALLY_DISPENSED');
    } finally { await ctx.server.close(); }
});

test('pharmacy: stock cannot be adjusted below zero', async () => {
    const fake = {
        $transaction: async fn => fn(fake),
        medicineBatch: {
            findFirst: async () => ({ id: UID(1), quantity: 5, expiryDate: future(100) }),
            updateMany: async () => ({ count: 0 })
        }
    };
    const { server, call } = await boot(makeUser('PH', [['pharmacy:manage']]), fake);
    try {
        const res = await call('POST', `/pharmacy/medicines/${UID(8)}/adjust`, { batchId: UID(1), quantityChange: -9, reason: 'Damaged' });
        assert.equal(res.status, 409);
    } finally { await server.close(); }
});

test('pharmacy: reading stock needs pharmacy:read, and ids are validated', async () => {
    let ctx = await boot(makeUser('X', [['billing:read']]), {});
    try {
        assert.equal((await ctx.call('GET', '/pharmacy/medicines')).status, 403);
    } finally { await ctx.server.close(); }

    ctx = await boot(makeUser('PH', [['pharmacy:manage']]), {});
    try {
        assert.equal((await ctx.call('POST', '/pharmacy/medicines/not-a-uuid/stock', {})).status, 400);
    } finally { await ctx.server.close(); }
});

test('pharmacy: direct counter sale deducts FEFO stock, supports bundles, and records movements', async () => {
    const batches = [
        { id: UID(1), medicineId: UID(8), quantity: 20, expiryDate: future(300) },
        { id: UID(2), medicineId: UID(8), quantity: 5, expiryDate: future(20) }
    ];
    const state = { updates: [], movements: [], sale: null };
    const fake = {
        $transaction: async fn => fn(fake),
        medicine: {
            findMany: async () => [{ id: UID(8), name: 'Paracetamol 650', isActive: true, sellingPrice: 2.5, packSize: 10 }]
        },
        medicineBatch: {
            findMany: async () => batches.filter(b => b.quantity > 0).sort((a, b) => a.expiryDate - b.expiryDate),
            updateMany: async ({ where, data }) => {
                const batch = batches.find(b => b.id === where.id);
                const take = data.quantity.decrement;
                if (batch.quantity < take) return { count: 0 };
                batch.quantity -= take;
                state.updates.push([batch.id, take]);
                return { count: 1 };
            }
        },
        pharmacySale: {
            create: async ({ data }) => {
                state.sale = data;
                return {
                    id: UID(9),
                    ...data,
                    createdAt: new Date(),
                    patient: null,
                    prescription: null,
                    soldBy: { id: UID(1), displayName: 'Test User' },
                    items: data.items.create.map((entry, idx) => ({
                        id: UID(20 + idx),
                        ...entry,
                        batch: { id: entry.batchId, batchNumber: `B${idx + 1}`, expiryDate: future(30), medicine: { id: UID(8), name: 'Paracetamol 650', strength: '650', form: 'TABLET', packSize: 10, packUnit: 'Strip' } }
                    }))
                };
            }
        },
        stockMovement: { create: async ({ data }) => { state.movements.push(data); } }
    };

    const { server, call } = await boot(makeUser('PH', [['pharmacy:dispense']]), fake);
    try {
        const res = await call('POST', '/pharmacy/sales', {
            note: 'Walk-in',
            items: [{ medicineId: UID(8), bundles: 1 }, { medicineId: UID(8), quantity: 2 }]
        });
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.deepEqual(state.updates, [[UID(2), 5], [UID(1), 5], [UID(1), 2]]);
        assert.equal(Number(state.sale.total), 30); // 12 units * 2.50
        assert.equal(body.data.totalUnits, 12);
        assert.equal(state.movements.length, 3);
        assert.ok(state.movements.every(m => m.type === 'DISPENSE_OUT' && m.reason === 'Counter sale: Walk-in'));
    } finally { await server.close(); }
});

test('pharmacy: counter sale rejects insufficient unexpired stock and requires pharmacy:dispense', async () => {
    const fake = {
        $transaction: async fn => fn(fake),
        medicine: {
            findMany: async () => [{ id: UID(8), name: 'Paracetamol 650', isActive: true, sellingPrice: 2.5, packSize: 10 }]
        },
        medicineBatch: {
            findMany: async () => [{ id: UID(1), medicineId: UID(8), quantity: 4, expiryDate: future(30) }],
            updateMany: async () => ({ count: 1 })
        }
    };

    let ctx = await boot(makeUser('PH', [['pharmacy:dispense']]), fake);
    try {
        const res = await ctx.call('POST', '/pharmacy/sales', { items: [{ medicineId: UID(8), quantity: 10 }] });
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.errors.shortages[0].missing, 6);
        assert.equal(body.errors.shortages[0].available, 4);
    } finally { await ctx.server.close(); }

    ctx = await boot(makeUser('X', [['pharmacy:read']]), {});
    try {
        assert.equal((await ctx.call('POST', '/pharmacy/sales', { items: [{ medicineId: UID(8), quantity: 1 }] })).status, 403);
    } finally { await ctx.server.close(); }
});

// ---- Laboratory ----------------------------------------------------------------

test('lab: a result cannot be entered before the sample is collected', async () => {
    const fake = {
        $transaction: async fn => fn(fake),
        labOrderItem: {
            findUnique: async () => ({ id: UID(1), status: 'ORDERED', orderId: UID(2), order: { status: 'ORDERED' }, test: {}, result: null })
        }
    };
    const { server, call } = await boot(makeUser('LAB', [['lab:process']]), fake);
    try {
        const res = await call('POST', `/lab/items/${UID(1)}/result`, { value: '12' });
        assert.equal(res.status, 409);
    } finally { await server.close(); }
});

test('lab: entering the last result completes the order; verified results are locked', async () => {
    const calls = { orderUpdate: null };
    const fake = {
        $transaction: async fn => fn(fake),
        labOrderItem: {
            findUnique: async () => ({ id: UID(1), status: 'SAMPLE_COLLECTED', orderId: UID(2), order: { status: 'SAMPLE_COLLECTED' }, test: { unit: 'g/dL', referenceRange: '12-16' }, result: null }),
            update: async () => ({}),
            count: async () => 0
        },
        labResult: { upsert: async () => ({}) },
        labOrder: {
            update: async ({ data }) => { calls.orderUpdate = data; },
            findFirst: async () => ({ id: UID(2), orderNumber: 'LAB-1', status: 'COMPLETED', priority: 'ROUTINE', patient: {}, orderedBy: null, items: [], samples: [] })
        }
    };
    let ctx = await boot(makeUser('LAB', [['lab:process']]), fake);
    try {
        const res = await ctx.call('POST', `/lab/items/${UID(1)}/result`, { value: '13.2', flag: 'NORMAL' });
        assert.equal(res.status, 200);
        assert.equal(calls.orderUpdate.status, 'COMPLETED');
        assert.ok(calls.orderUpdate.completedAt instanceof Date);
    } finally { await ctx.server.close(); }

    fake.labOrderItem.findUnique = async () => ({ id: UID(1), status: 'COMPLETED', orderId: UID(2), order: { status: 'COMPLETED' }, test: {}, result: { verifiedAt: new Date() } });
    ctx = await boot(makeUser('LAB', [['lab:process']]), fake);
    try {
        const res = await ctx.call('POST', `/lab/items/${UID(1)}/result`, { value: '9' });
        assert.equal(res.status, 409);
    } finally { await ctx.server.close(); }
});

test('lab: a doctor only sees orders for patients in scope', async () => {
    let where = null;
    const doctor = makeUser('DOCTOR', [['lab:read', 'ASSIGNED']], { employeeId: UID(5) });
    const { server, call } = await boot(doctor, {
        labOrder: { count: async args => { where = args.where; return 0; }, findMany: async () => [] }
    });
    try {
        const res = await call('GET', '/lab/orders');
        assert.equal(res.status, 200);
        assert.ok(where.patient.OR, 'patient scope filter must be applied');
    } finally { await server.close(); }
});
