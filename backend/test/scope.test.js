const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

// ---- A tiny in-memory "database" with a Prisma-style where evaluator ----------
// It understands the subset of Prisma filters these modules produce (AND, OR,
// some, none, nested relations, comparison operators, null). That lets the tests
// check what each user can actually SEE, not just the shape of a query.

const OPERATORS = ['equals', 'in', 'not', 'lt', 'lte', 'gt', 'gte', 'contains', 'mode'];
const isOperatorObject = value => Object.keys(value).length > 0 && Object.keys(value).every(key => OPERATORS.includes(key));
const toNumber = value => (value instanceof Date ? value.getTime() : value);

function compare(value, operators) {
    return Object.entries(operators).every(([op, expected]) => {
        if (op === 'mode') return true;
        if (op === 'equals') return value === expected;
        if (op === 'in') return expected.includes(value);
        if (op === 'not') return value !== expected;
        if (op === 'contains') return typeof value === 'string' && value.toLowerCase().includes(String(expected).toLowerCase());
        if (value === null || value === undefined) return false;
        if (op === 'lt') return toNumber(value) < toNumber(expected);
        if (op === 'lte') return toNumber(value) <= toNumber(expected);
        if (op === 'gt') return toNumber(value) > toNumber(expected);
        if (op === 'gte') return toNumber(value) >= toNumber(expected);

        return false;
    });
}

function matches(record, where) {
    if (!where) return true;

    return Object.entries(where).every(([key, condition]) => {
        if (key === 'AND') return [].concat(condition).every(item => matches(record, item));
        if (key === 'OR') return condition.some(item => matches(record, item));

        const value = record[key];

        if (condition === null) return value === null || value === undefined;

        if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
            if ('some' in condition) return Array.isArray(value) && value.some(item => matches(item, condition.some));
            if ('none' in condition) return !(value || []).some(item => matches(item, condition.none));
            if (isOperatorObject(condition)) return compare(value, condition);

            return value !== null && value !== undefined && matches(value, condition);
        }

        return value === condition;
    });
}

const rows = (list, args = {}) => list.filter(item => matches(item, args.where)).slice(args.skip || 0, args.take ? (args.skip || 0) + args.take : undefined);

// ---- Fixtures ------------------------------------------------------------------

const U = n => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
const DAY = 24 * 3600 * 1000;

function hidden(object, name, value) {
    Object.defineProperty(object, name, { value, enumerable: false, writable: true, configurable: true });
}

function buildWorld() {
    const { hospitalToday } = freshRequire('../src/utils/time');
    const today = hospitalToday();
    const day = offset => new Date(today.getTime() + offset * DAY);
    const world = { today, day, audits: [], assignments: [], nextId: 100 };

    const ward = (id, code, name) => {
        const w = { id, code, name, type: 'GENERAL', floor: '1', isActive: true };
        hidden(w, 'nurses', []); // filled below from world.assignments
        Object.defineProperty(w, 'nurses', { enumerable: false, get: () => world.assignments.filter(a => a.wardId === id) });

        return w;
    };

    world.wards = { A: ward(U(201), 'WA', 'Ward A'), B: ward(U(202), 'WB', 'Ward B') };

    const employee = (id, type, status = 'ACTIVE') => ({ id, employeeCode: `EMP-${id.slice(0, 8)}`, type, status, archivedAt: null, firstName: 'F', lastName: type });
    world.employees = [
        employee(U(301), 'NURSE'), employee(U(302), 'NURSE'), employee(U(303), 'NURSE'), employee(U(304), 'NURSE', 'RESIGNED'),
        employee(U(311), 'DOCTOR'), employee(U(312), 'DOCTOR')
    ];
    const EMP = { N1: U(301), N2: U(302), N3: U(303), N_GONE: U(304), D1: U(311), D2: U(312) };
    world.EMP = EMP;

    const assign = (nurseId, wardKey, fromDate, toDate = null) => {
        const row = { id: U(world.nextId++), nurseId, wardId: world.wards[wardKey].id, fromDate, toDate, reason: null };
        world.assignments.push(row);

        return row;
    };
    // N1: Ward A running; Ward B finished today (toDate is the first day NOT assigned)
    assign(EMP.N1, 'A', day(-5));
    assign(EMP.N1, 'B', day(-20), today);
    // N2: Ward A starts tomorrow; Ward B ends tomorrow (so still assigned today)
    assign(EMP.N2, 'A', day(1));
    assign(EMP.N2, 'B', day(-3), day(1));
    // N3: none

    const bed = (wardKey, n) => ({ id: U(400 + n), bedNumber: `B${n}`, roomNumber: null, ward: world.wards[wardKey] });
    const doctorProfile = id => ({ employee: { firstName: 'Doc', lastName: id.slice(7, 8) } });

    const patient = (id, last, extra = {}) => {
        const p = { id, uhid: `UH-${last}`, firstName: 'Pat', lastName: last, archivedAt: null, status: 'ACTIVE', primaryDoctorId: null, doctorAssignments: [], appointments: [], ...extra };
        hidden(p, 'admissions', []);

        return p;
    };
    const admission = (id, p, status, wardKey, bedN, doctorId, { closedAllocation = false } = {}) => {
        const a = {
            id, admissionNumber: `ADM-${id.slice(0, 8)}`, patientId: p.id, patient: p, status, admittingDoctorId: doctorId, source: 'OPD',
            admittedAt: new Date('2026-11-20'), dischargedAt: status === 'DISCHARGED' ? new Date('2026-11-25') : null,
            admittingDoctor: doctorProfile(doctorId), department: null, dischargeSummary: null,
            bedAllocations: [{ id: U(500 + bedN), toAt: closedAllocation ? new Date('2026-11-25') : null, fromAt: new Date('2026-11-20'), bed: bed(wardKey, bedN) }]
        };
        p.admissions.push(a);

        return a;
    };

    const P = {
        P1: patient(U(1), 'One', { primaryDoctorId: EMP.D1 }),
        P2: patient(U(2), 'Two'),
        P3: patient(U(3), 'Three'),
        P4: patient(U(4), 'Zed'),
        P5: patient(U(5), 'Five', { appointments: [{ doctorId: EMP.D1 }] }),
        P6: patient(U(6), 'Six'),
        P7: patient(U(7), 'Seven')
    };
    const A = {
        A1: admission(U(11), P.P1, 'ADMITTED', 'A', 1, EMP.D2),
        A2: admission(U(12), P.P2, 'ADMITTED', 'B', 2, EMP.D1),
        A3: admission(U(13), P.P3, 'UNDER_TREATMENT', 'A', 3, EMP.D2),
        A4: admission(U(14), P.P4, 'DISCHARGED', 'A', 4, EMP.D2, { closedAllocation: true }),
        A6: admission(U(16), P.P6, 'ADMITTED', 'B', 6, EMP.D2),
        A7: admission(U(17), P.P7, 'DISCHARGED', 'A', 7, EMP.D1, { closedAllocation: true })
    };
    // P6 was first in Ward A and was moved to Ward B: an old closed allocation in A, a current one in B
    A.A6.bedAllocations.unshift({ id: U(560), toAt: new Date('2026-11-22'), fromAt: new Date('2026-11-20'), bed: bed('A', 8) });

    world.patients = Object.values(P);
    world.admissions = Object.values(A);
    world.P = P;
    world.A = A;
    world.summaries = [A.A4, A.A7].map(a => ({ id: U(900 + Number(a.id.slice(0, 8), 16)), admissionId: a.id, admission: a, finalDiagnosis: 'x', conditionAtDischarge: 'Stable', doctorName: 'Dr X', followUpDate: null, pdfDocumentId: null }));

    return world;
}

const NURSE_PERMS = ['patients:read', 'patients:update', 'admissions:read', 'discharge:read', 'reports:read', 'lab:read', 'prescriptions:read'];
const DOCTOR_PERMS = ['patients:read', 'patients:update', 'admissions:read', 'discharge:read', 'reports:read', 'lab:read'];

function account(id, roleKey, perms, employeeId, scope = 'ASSIGNED') {
    return {
        id, email: `${id.slice(0, 8)}@example.com`, displayName: roleKey, isActive: true, tokenVersion: 0, mustChangePassword: false,
        employeeId, employee: employeeId ? { status: 'ACTIVE' } : null,
        role: { key: roleKey, permissions: perms.map(key => ({ scope: typeof scope === 'function' ? scope(key) : scope, permission: { key } })) }
    };
}

async function setup() {
    const world = buildWorld();
    const { EMP } = world;
    const ALL = ['staff:read', 'staff:reassign_duties', 'staff:manage_account', 'staff:create', 'staff:update', 'wards:read'];

    const users = {
        N1: account(U(701), 'NURSE', NURSE_PERMS, EMP.N1),
        N2: account(U(702), 'NURSE', NURSE_PERMS, EMP.N2),
        N3: account(U(703), 'NURSE', NURSE_PERMS, EMP.N3),
        D1: account(U(711), 'DOCTOR', DOCTOR_PERMS, EMP.D1),
        D2: account(U(712), 'DOCTOR', DOCTOR_PERMS, EMP.D2),
        REC: account(U(721), 'RECEPTIONIST', ['patients:read', 'appointments:read'], null, 'ALL'),
        HA: account(U(731), 'HOSPITAL_ADMIN', ALL, null, 'ALL'),
        SA: account(U(732), 'SUPER_ADMIN', ALL, null, 'ALL'),
        // an older database may still give HR the write permissions: the role check must hold
        HR: account(U(733), 'HR_MANAGER', ALL, null, 'ALL')
    };
    world.users = users;

    const audit = [];
    const prisma = {
        userAccount: { findUnique: async ({ where }) => Object.values(users).find(u => u.id === where.id) || null },
        patient: {
            findMany: async args => rows(world.patients, args),
            findFirst: async args => rows(world.patients, args)[0] || null,
            findUnique: async ({ where }) => world.patients.find(p => p.id === where.id) || null,
            count: async args => rows(world.patients, { where: args.where }).length
        },
        admission: {
            findMany: async args => rows(world.admissions, args),
            findFirst: async args => rows(world.admissions, args)[0] || null,
            count: async args => rows(world.admissions, { where: args.where }).length
        },
        dischargeSummary: {
            findMany: async args => rows(world.summaries, args),
            count: async args => rows(world.summaries, { where: args.where }).length
        },
        patientDocument: { count: async () => 0, findMany: async () => [] },
        insuranceClaim: { count: async () => 0 },
        bed: { count: async () => 0 },
        employee: {
            count: async () => 3,
            findUnique: async ({ where }) => world.employees.find(e => e.id === where.id) || null
        },
        appointment: { count: async () => 0 },
        ward: {
            findMany: async () => Object.values(world.wards),
            findUnique: async ({ where }) => Object.values(world.wards).find(w => w.id === where.id) || null
        },
        nurseWardAssignment: {
            findMany: async ({ where }) => world.assignments.filter(a => a.nurseId === where.nurseId).map(a => ({ ...a, ward: Object.values(world.wards).find(w => w.id === a.wardId) })),
            findFirst: async args => {
                const row = rows(world.assignments, args)[0];

                return row ? { ...row, ward: Object.values(world.wards).find(w => w.id === row.wardId) } : null;
            },
            create: async ({ data }) => {
                const row = { id: U(world.nextId++), toDate: null, reason: null, ...data };
                world.assignments.push(row);

                return { ...row, ward: Object.values(world.wards).find(w => w.id === row.wardId) };
            },
            updateMany: async ({ where, data }) => {
                const hit = rows(world.assignments, { where });
                hit.forEach(row => Object.assign(row, data));

                return { count: hit.length };
            },
            delete: async () => { throw new Error('assignments must never be deleted'); },
            deleteMany: async () => { throw new Error('assignments must never be deleted'); }
        },
        auditLog: { create: async ({ data }) => { audit.push(data); } },
        $transaction: async arg => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma))
    };
    world.audits = audit;

    installFakePrisma(prisma);
    const server = await startApp(freshRequire('../src/app'));

    const as = key => {
        const user = users[key];
        const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });

        return (method, path, body) => fetch(`${server.base}/api${path}`, {
            method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
        });
    };

    return { world, server, as };
}

const patientIds = async res => ((await res.json()).patients || []).map(p => p.lastName).sort();
const admissionIds = async res => ((await res.json()).data || []).map(a => a.patient.lastName).sort();

// ---- Nurse: patients ---------------------------------------------------------

test('nurse sees only patients admitted to wards they are assigned to today', async () => {
    const { server, as } = await setup();
    try {
        assert.deepEqual(await patientIds(await as('N1')('GET', '/patients')), ['One', 'Three'], 'Ward A: open admissions only');
        // N2: Ward A has not started, Ward B ends tomorrow. Six was moved A -> B, so only the current bed counts.
        assert.deepEqual(await patientIds(await as('N2')('GET', '/patients')), ['Six', 'Two']);
        assert.deepEqual(await patientIds(await as('N3')('GET', '/patients')), [], 'no assignment, no patients');
    } finally { await server.close(); }
});

test('nurse cannot read, or learn about, a patient outside their wards', async () => {
    const { world, server, as } = await setup();
    try {
        const n1 = as('N1');
        assert.equal((await n1('GET', `/patients/${world.P.P1.id}`)).status, 200);
        assert.equal((await n1('GET', `/patients/${world.P.P2.id}`)).status, 404, 'other ward');
        assert.equal((await n1('GET', `/patients/${world.P.P4.id}`)).status, 404, 'discharged: no longer in the ward');
        assert.equal((await n1('GET', `/patients/${world.P.P5.id}`)).status, 404, 'outpatient, no explicit assignment');
        assert.equal((await n1('GET', `/patients?search=Two`)).status, 200);
        assert.deepEqual(await patientIds(await n1('GET', '/patients?search=Two')), [], 'a search cannot widen the scope');
        assert.equal((await n1('PUT', `/patients/${world.P.P2.id}`, { firstName: 'Changed' })).status, 404, 'cannot edit it either');
    } finally { await server.close(); }
});

test('assignment dates: scheduled not yet active, ended-today inactive, ends-tomorrow still active', async () => {
    const { world, as, server } = await setup();
    try {
        const { patientScopeFilter } = freshRequire('../src/utils/scope');
        const seen = key => world.patients.filter(p => matches(p, patientScopeFilter({ role: 'NURSE', employeeId: world.EMP[key] }, 'ASSIGNED'))).map(p => p.lastName).sort();

        assert.deepEqual(seen('N1'), ['One', 'Three']);
        assert.deepEqual(seen('N2'), ['Six', 'Two']);
        void as;
    } finally { await server.close(); }
});

test('a nurse moves with the patient: transferred out of the ward means no access', async () => {
    const { world, server, as } = await setup();
    try {
        // Move P1 from Ward A to Ward B: close the allocation in A, open one in B
        const a1 = world.A.A1;
        a1.bedAllocations[0].toAt = new Date();
        a1.bedAllocations.push({ id: U(570), toAt: null, fromAt: new Date(), bed: { id: U(571), bedNumber: 'B9', ward: world.wards.B } });

        assert.deepEqual(await patientIds(await as('N1')('GET', '/patients')), ['Three']);
        assert.ok((await patientIds(await as('N2')('GET', '/patients'))).includes('One'));
    } finally { await server.close(); }
});

// ---- Nurse: admissions, discharges, documents, dashboard ----------------------

test('nurse admissions: open admissions in their wards only, and a status filter cannot widen it', async () => {
    const { world, server, as } = await setup();
    try {
        const n1 = as('N1');
        assert.deepEqual(await admissionIds(await n1('GET', '/admissions')), ['One', 'Three']);
        assert.deepEqual(await admissionIds(await n1('GET', '/admissions?status=DISCHARGED')), [], 'cannot ask for discharged ones');
        assert.deepEqual(await admissionIds(await n1('GET', '/admissions?status=ACTIVE')), ['One', 'Three']);
        assert.equal((await n1('GET', `/admissions/${world.A.A1.id}`)).status, 200);
        assert.equal((await n1('GET', `/admissions/${world.A.A2.id}`)).status, 404);
        assert.equal((await n1('GET', `/admissions/${world.A.A4.id}`)).status, 404, 'discharged stay in my ward is history, not mine');
        assert.equal((await n1('POST', '/admissions', { patientId: world.P.P5.id })).status, 403, 'nurses cannot admit');
        assert.deepEqual(await admissionIds(await as('N3')('GET', '/admissions')), []);
    } finally { await server.close(); }
});

test('nurse discharges list is limited the same way', async () => {
    const { server, as } = await setup();
    try {
        const body = await (await as('N1')('GET', '/admissions/discharges')).json();
        assert.deepEqual(body.data, [], 'discharged patients have left the ward');
    } finally { await server.close(); }
});

test('nurse documents: allowed for a patient in the ward, forbidden otherwise', async () => {
    const { world, server, as } = await setup();
    try {
        const n1 = as('N1');
        assert.equal((await n1('GET', `/documents/patient/${world.P.P1.id}`)).status, 200);
        assert.equal((await n1('GET', `/documents/patient/${world.P.P2.id}`)).status, 403);
        assert.equal((await n1('GET', `/documents/patient/${world.P.P4.id}`)).status, 403);
        assert.equal((await as('N3')('GET', `/documents/patient/${world.P.P1.id}`)).status, 403);
    } finally { await server.close(); }
});

test('dashboard: the patient total follows the scope', async () => {
    const { server, as } = await setup();
    try {
        const total = async key => (await (await as(key)('GET', '/dashboard')).json()).data.totalPatients;

        assert.equal(await total('N1'), 2, 'nurse: patients in Ward A');
        assert.equal(await total('N3'), 0, 'nurse without a ward');
        assert.equal(await total('D1'), 3, 'doctor: primary, appointment, admitted by them');
        assert.equal(await total('REC'), 7, 'a role with ALL scope still sees the hospital total');

        const names = (await (await as('N1')('GET', '/dashboard')).json()).data.recentPatients;
        assert.deepEqual(names, [], 'patient names are only listed to ALL-scope roles');
    } finally { await server.close(); }
});

// ---- Doctors keep working ----------------------------------------------------

test('doctor access is unchanged: primary patient, appointment, admitting doctor', async () => {
    const { world, server, as } = await setup();
    try {
        const d1 = as('D1');
        assert.deepEqual(await patientIds(await d1('GET', '/patients')), ['Five', 'One', 'Two']);
        assert.equal((await d1('GET', `/patients/${world.P.P1.id}`)).status, 200);
        assert.equal((await d1('GET', `/patients/${world.P.P3.id}`)).status, 404);
        // D2 admitted One, Three, Six (open) and Zed (discharged, so not an admitted patient any more)
        assert.deepEqual(await patientIds(await as('D2')('GET', '/patients')), ['One', 'Six', 'Three']);

        // admissions: ones they admitted, plus those of patients they treat (including a discharged stay they admitted)
        assert.deepEqual(await admissionIds(await d1('GET', '/admissions')), ['One', 'Seven', 'Two']);
        assert.equal((await d1('GET', `/admissions/${world.A.A3.id}`)).status, 404);
        assert.equal((await d1('GET', `/documents/patient/${world.P.P1.id}`)).status, 200);
        assert.equal((await d1('GET', `/documents/patient/${world.P.P3.id}`)).status, 403);
    } finally { await server.close(); }
});

test('doctor discharge search cannot leak other patients\' summaries', async () => {
    const { server, as } = await setup();
    try {
        const d1 = as('D1');
        const plain = await (await d1('GET', '/admissions/discharges')).json();
        assert.deepEqual(plain.data.map(row => row.patient.lastName), ['Seven'], 'only the discharge of a patient they treat');

        // "Zed" is another doctor's discharged patient. Before the fix the search replaced the scope.
        const searched = await (await d1('GET', '/admissions/discharges?search=Zed')).json();
        assert.deepEqual(searched.data, []);

        const own = await (await d1('GET', '/admissions/discharges?search=Seven')).json();
        assert.equal(own.data.length, 1);
    } finally { await server.close(); }
});

test('other roles under ASSIGNED still see no patients (pharmacist, lab technician unchanged)', () => {
    const { patientScopeFilter, MATCH_NOTHING } = freshRequire('../src/utils/scope');

    for (const role of ['PHARMACIST', 'LAB_TECHNICIAN', 'RECEPTIONIST', 'ACCOUNTANT']) {
        assert.deepEqual(patientScopeFilter({ role, employeeId: 'e' }, 'ASSIGNED'), MATCH_NOTHING, role);
    }

    assert.deepEqual(patientScopeFilter({ role: 'NURSE', employeeId: 'e' }, 'OWN'), MATCH_NOTHING);
    assert.deepEqual(patientScopeFilter({ role: 'NURSE', employeeId: 'e' }, 'ALL'), {});
});

// ---- Ward assignment management ----------------------------------------------

test('ward assignments: HR Manager can read but not change; other roles are refused', async () => {
    const { world, server, as } = await setup();
    try {
        const hr = as('HR');
        assert.equal((await hr('GET', `/staff/nurses/${world.EMP.N1}/wards`)).status, 200);
        assert.equal((await hr('GET', '/staff/wards')).status, 200);
        assert.equal((await hr('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id })).status, 403, 'HR is read-only even with the permission row');
        assert.equal((await hr('POST', `/staff/nurses/${world.EMP.N1}/wards/${world.assignments[0].id}/end`)).status, 403);

        for (const key of ['N1', 'D1', 'REC']) {
            assert.equal((await as(key)('GET', `/staff/nurses/${world.EMP.N1}/wards`)).status, 403, `${key} cannot read assignments`);
            assert.equal((await as(key)('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id })).status, 403);
        }

        assert.equal(world.assignments.length, 4, 'nothing changed');
    } finally { await server.close(); }
});

test('ward assignments: assigning gives the nurse that ward\'s patients; ending removes access and keeps history', async () => {
    const { world, server, as } = await setup();
    try {
        const ha = as('HA');
        const n3 = as('N3');
        assert.deepEqual(await patientIds(await n3('GET', '/patients')), []);

        const created = await ha('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id, reason: 'Cover' });
        const body = await created.json();
        assert.equal(created.status, 201);
        assert.equal(body.data.status, 'current');
        assert.equal(body.data.fromDate, world.today.toISOString().slice(0, 10), 'starts today by default');
        assert.deepEqual(await patientIds(await n3('GET', '/patients')), ['One', 'Three'], 'access follows the assignment at once');

        const ended = await ha('POST', `/staff/nurses/${world.EMP.N3}/wards/${body.data.id}/end`);
        const endedBody = await ended.json();
        assert.equal(ended.status, 200);
        assert.equal(endedBody.data.status, 'ended');
        assert.equal(endedBody.data.toDate, world.today.toISOString().slice(0, 10));
        assert.deepEqual(await patientIds(await n3('GET', '/patients')), [], 'access stops the same day');

        // history is kept: the row is still there and still listed
        const history = (await (await ha('GET', `/staff/nurses/${world.EMP.N3}/wards`)).json()).data;
        assert.equal(history.length, 1);
        assert.equal(history[0].status, 'ended');
        assert.ok(world.assignments.some(a => a.id === body.data.id));

        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N3}/wards/${body.data.id}/end`)).status, 409, 'cannot end it twice');

        const actions = world.audits.map(a => a.action);
        assert.ok(actions.includes('WARD_ASSIGNMENT_CREATE') && actions.includes('WARD_ASSIGNMENT_END'));
        assert.equal(world.audits.find(a => a.action === 'WARD_ASSIGNMENT_END').actorId, world.users.HA.id);
    } finally { await server.close(); }
});

test('ward assignments: validation and conflicts', async () => {
    const { world, server, as } = await setup();
    try {
        const ha = as('HA');
        const url = `/staff/nurses/${world.EMP.N1}/wards`;

        assert.equal((await ha('POST', url, { wardId: world.wards.A.id })).status, 409, 'already assigned to Ward A');
        // the database allows one open (no end date) ward assignment per nurse, so another ward is refused with a clear answer
        const other = await ha('POST', url, { wardId: world.wards.B.id });

        assert.equal(other.status, 409);
        assert.match((await other.json()).message, /one ward at a time/);
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: U(999) })).status, 404, 'unknown ward');
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.D1}/wards`, { wardId: world.wards.A.id })).status, 404, 'a doctor is not a nurse');
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N_GONE}/wards`, { wardId: world.wards.A.id })).status, 409, 'resigned nurse');
        assert.equal((await ha('POST', url, {})).status, 400);
        assert.equal((await ha('POST', url, { wardId: 'nope' })).status, 400);
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id, fromDate: '2020-01-01' })).status, 400, 'too far in the past');
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id, fromDate: '2099-01-01' })).status, 400, 'too far ahead');
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id, fromDate: '2026-13-45' })).status, 400);
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N3}/wards`, { wardId: world.wards.A.id, extra: 1 })).status, 400, 'unknown fields are rejected');
        assert.equal((await ha('GET', '/staff/nurses/not-a-uuid/wards')).status, 400);
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N1}/wards/${world.assignments[2].id}/end`)).status, 404, 'an assignment of another nurse');
        assert.equal((await ha('POST', `/staff/nurses/${world.EMP.N1}/wards/${U(998)}/end`)).status, 404);

        assert.equal(world.assignments.length, 4, 'every refused request changed nothing');
    } finally { await server.close(); }
});

test('ward assignments: a scheduled assignment can be ended before it starts, and a future end date keeps access until then', async () => {
    const { world, server, as } = await setup();
    try {
        const ha = as('HA');
        const scheduled = world.assignments[2]; // N2, Ward A, starts tomorrow
        const ended = await (await ha('POST', `/staff/nurses/${world.EMP.N2}/wards/${scheduled.id}/end`)).json();

        assert.equal(ended.data.status, 'ended');
        assert.equal(scheduled.toDate.getTime(), scheduled.fromDate.getTime(), 'zero-length: it never became active');
        assert.deepEqual(await patientIds(await as('N2')('GET', '/patients')), ['Six', 'Two'], 'unchanged');

        const list = (await (await ha('GET', `/staff/nurses/${world.EMP.N2}/wards`)).json()).data;
        assert.deepEqual(list.map(row => row.status).sort(), ['current', 'ended'], 'Ward B (ends tomorrow) is still current');
    } finally { await server.close(); }
});

test('ward assignments: untrusted origins are refused, nothing is ever deleted', async () => {
    const { world, server, as } = await setup();
    try {
        void as;
        const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, { subject: world.users.HA.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client' });
        const res = await fetch(`${server.base}/api/staff/nurses/${world.EMP.N3}/wards`, {
            method: 'POST', headers: { Origin: 'https://evil.example', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ wardId: world.wards.A.id })
        });
        assert.equal(res.status, 403);
        assert.equal(world.assignments.length, 4);

        const source = require('fs').readFileSync(require.resolve('../src/modules/staff/staff.wardAssignments.js'), 'utf8');
        assert.ok(!/\.delete\(|deleteMany\(/.test(source), 'the service never deletes assignments');
    } finally { await server.close(); }
});

test('hospitalToday is the hospital-local date, not the server date', () => {
    const { hospitalToday } = freshRequire('../src/utils/time');

    assert.equal(hospitalToday(new Date('2026-11-28T20:00:00Z'), 'Asia/Kolkata').toISOString(), '2026-11-29T00:00:00.000Z');
    assert.equal(hospitalToday(new Date('2026-11-28T20:00:00Z'), 'UTC').toISOString(), '2026-11-28T00:00:00.000Z');
    assert.equal(hospitalToday(new Date('2026-11-28T03:00:00Z'), 'America/New_York').toISOString(), '2026-11-27T00:00:00.000Z');
});
