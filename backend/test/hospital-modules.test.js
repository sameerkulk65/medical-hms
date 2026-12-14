// Tests for documents, admissions/discharge and insurance. They run against an
// in-memory fake database (see helpers.js), so they check routes, permissions and
// business rules, NOT real PostgreSQL behaviour.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

async function boot(user, fake = {}) {
    installFakePrisma({
        userAccount: { findUnique: async () => user },
        auditLog: { create: async () => {} },
        documentAccessLog: { create: async () => {} },
        ...fake
    });

    const server = await startApp(freshRequire('../src/app'));
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
        subject: user.id, expiresIn: '5m', issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
    });
    const call = (method, p, body) => fetch(`${server.base}/api${p}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const upload = (p, bytes, { type = 'application/pdf', name = 'scan.pdf' } = {}) => fetch(`${server.base}/api${p}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': type, 'X-File-Name': encodeURIComponent(name) },
        body: bytes
    });

    return { server, call, upload, token };
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32), Buffer.from([0xff, 0xd9])]);

// ---- Endpoint availability ----------------------------------------------------------------

test('every module route is mounted: no token gives 401, never 404', async () => {
    installFakePrisma({});
    const server = await startApp(freshRequire('../src/app'));

    try {
        const paths = [
            '/dashboard', '/patients', '/appointments', '/staff/directory?type=DOCTOR', '/pharmacy/summary', '/pharmacy/medicines',
            '/lab/summary', '/lab/orders', '/billing/summary', '/billing/invoices', '/documents/categories',
            '/admissions', '/admissions/summary', '/admissions/wards', '/admissions/discharges',
            '/insurance/summary', '/insurance/providers', '/insurance/policies', '/insurance/claims', '/insurance/preauths'
        ];

        for (const p of paths) {
            const res = await fetch(`${server.base}/api${p}`);

            assert.equal(res.status, 401, `${p} should require sign-in (got ${res.status})`);
        }

        const health = await (await fetch(`${server.base}/api/health`)).json();

        for (const name of ['auth', 'patients', 'dashboard', 'staff', 'appointments', 'pharmacy', 'lab', 'billing', 'documents', 'admissions', 'insurance']) {
            assert.ok(health.modules.includes(name), `health lists ${name}`);
        }

        const missing = await fetch(`${server.base}/api/nothing-here`);

        assert.equal(missing.status, 404);
        assert.match((await missing.json()).endpoint, /GET \/api\/nothing-here/);
    } finally { await server.close(); }
});

// ---- Patient documents -----------------------------------------------------------------------

function documentFake(dir, { patientInScope = true } = {}) {
    const state = { documents: [], links: [], logs: [] };
    const fake = {
        patient: {
            findUnique: async () => ({ id: UID(2), archivedAt: null }),
            findFirst: async () => (patientInScope ? { id: UID(2) } : null)
        },
        $transaction: async fn => fn(fake),
        document: {
            create: async ({ data }) => { const row = { id: UID(3), ...data, createdAt: new Date(), status: 'AVAILABLE', uploadedBy: { displayName: 'Test User' } }; state.documents.push(row); return row; }
        },
        patientDocument: {
            create: async ({ data }) => { const row = { ...data, document: state.documents[state.documents.length - 1] }; state.links.push(row); return row; }
        },
        dischargeSummary: { updateMany: async () => ({ count: 0 }) },
        documentAccessLog: { create: async ({ data }) => { state.logs.push(data.action); } }
    };

    return { fake, state };
}

test('documents: a valid PDF, JPEG and PNG are stored privately and recorded', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-docs-'));

    process.env.DOCUMENT_STORAGE_DIR = dir;

    const { fake, state } = documentFake(dir);
    const { server, upload } = await boot(makeUser('REC', [['reports:upload']]), fake);

    try {
        for (const [bytes, type, name] of [[PDF, 'application/pdf', 'id-card.pdf'], [JPEG, 'image/jpeg', 'photo.JPG'], [PNG, 'image/png', 'scan.png']]) {
            const res = await upload(`/documents/patient/${UID(2)}?category=PATIENT_ID&title=ID`, bytes, { type, name });

            assert.equal(res.status, 201, `${name} should upload`);
        }

        assert.equal(state.documents.length, 3);
        assert.ok(state.documents.every(doc => doc.storageProvider === 'local' && doc.bucket === 'patient-documents' && doc.sha256.length === 64));
        assert.ok(state.documents.every(doc => fs.existsSync(path.join(dir, doc.storageKey))), 'files exist on disk');
        assert.deepEqual(state.logs, ['UPLOAD', 'UPLOAD', 'UPLOAD']);

        // The storage folder is not exposed as a static URL.
        const guess = await fetch(`${server.base}/storage/patient-documents/${state.documents[0].storageKey}`);

        assert.equal(guess.status, 404);
    } finally { await server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.DOCUMENT_STORAGE_DIR; }
});

test('documents: executables, fake extensions, mismatched content and scripted PDFs are refused', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-docs-'));

    process.env.DOCUMENT_STORAGE_DIR = dir;

    const { fake, state } = documentFake(dir);
    const { server, upload } = await boot(makeUser('REC', [['reports:upload']]), fake);
    const url = `/documents/patient/${UID(2)}?category=OTHER`;
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(40)]);

    try {
        const cases = [
            ['program.exe', 'application/pdf', exe, 'executable extension'],
            ['report.exe.pdf', 'application/pdf', PDF, 'double extension hiding an executable'],
            ['notes.txt', 'application/pdf', PDF, 'unsupported extension'],
            ['fake.pdf', 'application/pdf', exe, 'content is not a PDF'],
            ['image.png', 'image/png', PDF, 'PDF bytes named .png'],
            ['scan.pdf', 'image/jpeg', PDF, 'declared type does not match'],
            ['evil.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n1 0 obj<</S/JavaScript/JS(app.alert(1))>>endobj'), 'PDF with JavaScript']
        ];

        for (const [name, type, bytes, why] of cases) {
            const res = await upload(url, bytes, { type, name });

            assert.equal(res.status, 400, `${why} must be rejected (got ${res.status})`);
        }

        // A type the endpoint does not accept at all is never parsed as a file.
        assert.equal((await upload(url, Buffer.from('plain'), { type: 'text/plain', name: 'a.pdf' })).status, 400);
        assert.equal(state.documents.length, 0, 'nothing was stored');
        assert.deepEqual(fs.readdirSync(dir), [], 'no file was written');
    } finally { await server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.DOCUMENT_STORAGE_DIR; }
});

test('documents: files over the size limit are refused', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-docs-'));

    process.env.DOCUMENT_STORAGE_DIR = dir;

    const { fake } = documentFake(dir);
    const { server, upload } = await boot(makeUser('REC', [['reports:upload']]), fake);

    try {
        const big = Buffer.concat([PDF, Buffer.alloc(16 * 1024 * 1024)]);
        const res = await upload(`/documents/patient/${UID(2)}?category=OTHER`, big);

        assert.equal(res.status, 413);
    } finally { await server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.DOCUMENT_STORAGE_DIR; }
});

test('documents: upload permission depends on the category and the patient scope', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-docs-'));

    process.env.DOCUMENT_STORAGE_DIR = dir;

    try {
        // Reports permission alone does not allow insurance documents.
        let ctx = await boot(makeUser('LAB', [['reports:upload']]), documentFake(dir).fake);

        assert.equal((await ctx.upload(`/documents/patient/${UID(2)}?category=INSURANCE_CLAIM`, PDF)).status, 403);
        await ctx.server.close();

        // Insurance staff can.
        ctx = await boot(makeUser('ACC', [['insurance:manage']]), documentFake(dir).fake);
        assert.equal((await ctx.upload(`/documents/patient/${UID(2)}?category=INSURANCE_CLAIM`, PDF)).status, 201);
        await ctx.server.close();

        // A doctor (ASSIGNED scope) cannot upload for a patient who is not theirs.
        ctx = await boot(makeUser('DOCTOR', [['reports:upload', 'ASSIGNED']], { employeeId: UID(5) }), documentFake(dir, { patientInScope: false }).fake);
        assert.equal((await ctx.upload(`/documents/patient/${UID(2)}?category=MEDICAL_REPORT`, PDF)).status, 403);
        await ctx.server.close();

        // ...but can for an assigned one.
        ctx = await boot(makeUser('DOCTOR', [['reports:upload', 'ASSIGNED']], { employeeId: UID(5) }), documentFake(dir, { patientInScope: true }).fake);
        assert.equal((await ctx.upload(`/documents/patient/${UID(2)}?category=MEDICAL_REPORT`, PDF)).status, 201);
        await ctx.server.close();

        // Nobody without any document permission.
        ctx = await boot(makeUser('HR', [['staff:read']]), documentFake(dir).fake);
        assert.equal((await ctx.upload(`/documents/patient/${UID(2)}?category=OTHER`, PDF)).status, 403);
        assert.equal((await ctx.call('GET', `/documents/patient/${UID(2)}`)).status, 403);
        await ctx.server.close();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.DOCUMENT_STORAGE_DIR; }
});

test('documents: viewing checks permission, records history, and unauthorised attempts are logged', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-docs-'));

    process.env.DOCUMENT_STORAGE_DIR = dir;
    fs.mkdirSync(path.join(dir, '2026/01'), { recursive: true });
    fs.writeFileSync(path.join(dir, '2026/01/doc.pdf'), PDF);

    const logs = [];
    const row = category => ({
        patientId: UID(2), title: 'Report', description: null, admissionId: null, patientInsuranceId: null, preAuthorizationId: null, claimId: null,
        document: { id: UID(3), category, status: 'AVAILABLE', storageKey: '2026/01/doc.pdf', mimeType: 'application/pdf', fileName: 'doc.pdf', sizeBytes: PDF.length, createdAt: new Date(), uploadedBy: { displayName: 'A' } }
    });
    const fake = {
        patient: { findFirst: async () => ({ id: UID(2) }) },
        patientDocument: { findUnique: async () => row('MEDICAL_REPORT') },
        documentAccessLog: { create: async ({ data }) => { logs.push(data.action); }, findMany: async () => [] }
    };

    try {
        let ctx = await boot(makeUser('DOC', [['reports:read']]), fake);
        const res = await ctx.call('GET', `/documents/${UID(3)}/file?disposition=attachment`);

        assert.equal(res.status, 200);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.match(res.headers.get('cache-control'), /no-store/);
        assert.match(res.headers.get('content-disposition'), /^attachment/);
        assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF);
        assert.deepEqual(logs, ['DOWNLOAD']);
        await ctx.server.close();

        logs.length = 0;
        ctx = await boot(makeUser('REC', [['reports:upload']]), fake);
        assert.equal((await ctx.call('GET', `/documents/${UID(3)}/file`)).status, 403);
        assert.deepEqual(logs, ['DENIED'], 'the refused attempt is on record');
        await ctx.server.close();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.DOCUMENT_STORAGE_DIR; }
});

test('documents: only an administrator can remove a document, and removal keeps the record', async () => {
    const updates = [];
    const fake = {
        patientDocument: { findUnique: async () => ({ patientId: UID(2), document: { id: UID(3), category: 'OTHER', status: 'AVAILABLE' } }) },
        $transaction: async fn => fn(fake),
        document: { update: async ({ data }) => { updates.push(data); } },
        documentAccessLog: { create: async () => {} }
    };

    let ctx = await boot(makeUser('DOC', [['reports:read'], ['reports:upload']]), fake);

    assert.equal((await ctx.call('DELETE', `/documents/${UID(3)}`, { reason: 'Wrong patient' })).status, 403);
    await ctx.server.close();

    ctx = await boot(makeUser('ADMIN', [['patients:archive']]), fake);
    assert.equal((await ctx.call('DELETE', `/documents/${UID(3)}`, {})).status, 400, 'a reason is required');
    assert.equal((await ctx.call('DELETE', `/documents/${UID(3)}`, { reason: 'Uploaded to the wrong patient' })).status, 200);
    assert.equal(updates[0].status, 'REMOVED');
    assert.ok(updates[0].removedAt instanceof Date);
    await ctx.server.close();
});

// ---- Admissions, beds, discharge -------------------------------------------------------------------

function admissionFake({ bedOpen = false, bedStatus = 'AVAILABLE', alreadyAdmitted = false } = {}) {
    const state = { bedUpdates: [], patientUpdates: [], allocations: [], admission: null };
    const bed = () => ({ id: UID(6), bedNumber: 'B-1', roomNumber: '101', wardId: UID(7), isActive: true, status: bedStatus, ward: { id: UID(7), name: 'General Ward', type: 'GENERAL', isActive: true }, allocations: bedOpen ? [{ id: UID(8) }] : [] });
    const fake = {
        $executeRawUnsafe: async () => 0, // write locks (utils/locks.js)
        $transaction: async fn => fn(fake),
        patient: { findUnique: async () => ({ id: UID(2), archivedAt: null }), update: async ({ data }) => { state.patientUpdates.push(data); } },
        doctorProfile: { findUnique: async () => ({ employeeId: UID(5), medicalRegistrationNumber: 'REG1', employee: { status: 'ACTIVE', archivedAt: null, firstName: 'A', lastName: 'B' } }) },
        department: { findFirst: async () => ({ id: UID(9) }) },
        bed: { findUnique: async () => bed(), update: async ({ data }) => { state.bedUpdates.push(data.status); } },
        bedStatusLog: { create: async () => {} },
        admission: {
            findFirst: async args => (args.where.status && alreadyAdmitted ? { admissionNumber: 'ADM-OLD' } : state.admission && args.where.id ? state.admission : null),
            create: async ({ data }) => {
                state.admission = {
                    id: UID(4), ...data, status: 'ADMITTED', dischargedAt: null, dischargeSummary: null,
                    patient: { id: UID(2), uhid: 'U1', firstName: 'P', lastName: 'Q' },
                    admittingDoctor: { employee: { firstName: 'A', lastName: 'B' } }, department: null,
                    bedAllocations: [{ id: UID(10), toAt: null, fromAt: data.admittedAt, bed: { id: UID(6), bedNumber: 'B-1', roomNumber: '101', ward: { id: UID(7), name: 'General Ward', type: 'GENERAL' } } }]
                };
                return state.admission;
            }
        },
        bedAllocation: { create: async ({ data }) => { state.allocations.push(data); } },
        patientDoctorAssignment: { create: async () => {} },
        patientDocument: { count: async () => 0 },
        insuranceClaim: { count: async () => 0 }
    };

    return { fake, state };
}

const ADMIT = { patientId: UID(2), doctorId: UID(5), bedId: UID(6), reason: 'Chest pain under observation' };
const RECEPTION = [['admissions:create'], ['beds:allocate'], ['admissions:read']];

test('admission: a free bed is assigned, marked occupied, and the patient becomes admitted', async () => {
    const { fake, state } = admissionFake();
    const { server, call } = await boot(makeUser('REC', RECEPTION), fake);

    try {
        const res = await call('POST', '/admissions', ADMIT);
        const body = await res.json();

        assert.equal(res.status, 201);
        assert.equal(body.data.bed.bedNumber, 'B-1');
        assert.deepEqual(state.bedUpdates, ['OCCUPIED']);
        assert.deepEqual(state.patientUpdates, [{ status: 'ADMITTED' }]);
        assert.equal(state.allocations.length, 1);
    } finally { await server.close(); }
});

test('admission: an occupied or unavailable bed cannot be assigned', async () => {
    for (const options of [{ bedOpen: true }, { bedStatus: 'MAINTENANCE' }, { bedStatus: 'OCCUPIED' }]) {
        const { fake, state } = admissionFake(options);
        const { server, call } = await boot(makeUser('REC', RECEPTION), fake);

        try {
            const res = await call('POST', '/admissions', ADMIT);

            assert.equal(res.status, 409, JSON.stringify(options));
            assert.equal(state.allocations.length, 0, 'nothing was written');
            assert.deepEqual(state.bedUpdates, []);
        } finally { await server.close(); }
    }
});

test('admission: a patient who is already admitted cannot be admitted again', async () => {
    const { fake, state } = admissionFake({ alreadyAdmitted: true });
    const { server, call } = await boot(makeUser('REC', RECEPTION), fake);

    try {
        const res = await call('POST', '/admissions', ADMIT);

        assert.equal(res.status, 409);
        assert.match((await res.json()).message, /already admitted/);
        assert.equal(state.allocations.length, 0);
    } finally { await server.close(); }
});

test('admission: role rules (bed permission, nurse cannot admit, doctor only under own name)', async () => {
    const { fake } = admissionFake();

    let ctx = await boot(makeUser('X', [['admissions:create']]), fake);
    assert.equal((await ctx.call('POST', '/admissions', ADMIT)).status, 403, 'admitting needs the bed permission too');
    await ctx.server.close();

    ctx = await boot(makeUser('NURSE', [['admissions:read', 'ASSIGNED'], ['beds:allocate']]), fake);
    assert.equal((await ctx.call('POST', '/admissions', ADMIT)).status, 403);
    await ctx.server.close();

    ctx = await boot(makeUser('DOCTOR', [['admissions:create', 'ASSIGNED'], ['beds:allocate', 'ASSIGNED']], { employeeId: UID(9) }), fake);
    assert.equal((await ctx.call('POST', '/admissions', ADMIT)).status, 403, 'a doctor cannot admit under another doctor');
    await ctx.server.close();

    ctx = await boot(makeUser('DOCTOR', [['admissions:create', 'ASSIGNED'], ['beds:allocate', 'ASSIGNED']], { employeeId: UID(5) }), admissionFake().fake);
    assert.equal((await ctx.call('POST', '/admissions', ADMIT)).status, 201, 'but can admit under their own name');
    await ctx.server.close();
});

test('discharge: closes the admission, frees the bed for cleaning, and cannot be repeated', async () => {
    const calls = { bed: [], patient: [], admission: [], summaries: 0, assignments: 0 };
    let admission = {
        id: UID(4), patientId: UID(2), status: 'ADMITTED', admittedAt: new Date(Date.now() - 3 * 86400000), dischargeSummary: null,
        admittingDoctorId: UID(5), admissionNumber: 'ADM-1', source: 'OPD', reason: 'r', diagnosisOnAdmission: null, notes: null, dischargedAt: null,
        patient: { id: UID(2), uhid: 'U1', firstName: 'P', lastName: 'Q' }, admittingDoctor: { employee: { firstName: 'A', lastName: 'B' } }, department: null, bedAllocations: []
    };
    const fake = {
        $executeRawUnsafe: async () => 0, // write locks (utils/locks.js)
        $transaction: async fn => fn(fake),
        doctorProfile: { findUnique: async () => ({ employeeId: UID(5), medicalRegistrationNumber: 'REG1', employee: { firstName: 'A', lastName: 'B' } }) },
        hospitalSettings: { findFirst: async () => ({ name: 'Medicare' }) },
        admission: {
            findFirst: async () => admission,
            findUnique: async () => admission,
            update: async ({ data }) => { calls.admission.push(data); admission = { ...admission, ...data }; }
        },
        dischargeSummary: { create: async ({ data }) => { calls.summaries += 1; admission = { ...admission, dischargeSummary: { id: UID(11), ...data, createdAt: new Date() } }; } },
        bedAllocation: { findFirst: async () => ({ id: UID(10), bedId: UID(6) }), update: async () => {} },
        bed: { update: async ({ data }) => { calls.bed.push(data.status); } },
        bedStatusLog: { create: async () => {} },
        patientDoctorAssignment: { updateMany: async () => { calls.assignments += 1; } },
        patient: { update: async ({ data }) => { calls.patient.push(data.status); } }
    };
    const body = { finalDiagnosis: 'Recovered well', treatmentSummary: 'Treated with antibiotics for three days.', conditionAtDischarge: 'RECOVERED', followUpInstructions: 'Review in one week', dischargingDoctorId: UID(5) };
    const { server, call } = await boot(makeUser('ADMIN', [['discharge:write'], ['discharge:read']]), fake);

    try {
        const early = await call('POST', `/admissions/${UID(4)}/discharge`, { ...body, dischargedAt: new Date(Date.now() - 10 * 86400000).toISOString() });

        assert.equal(early.status, 400, 'discharge cannot precede admission');

        const res = await call('POST', `/admissions/${UID(4)}/discharge`, body);

        assert.equal(res.status, 201);
        assert.deepEqual(calls.bed, ['CLEANING']);
        assert.deepEqual(calls.patient, ['DISCHARGED']);
        assert.equal(calls.admission[0].status, 'DISCHARGED');
        assert.ok(calls.admission[0].dischargedAt instanceof Date);
        assert.equal(calls.summaries, 1);
        assert.equal((await res.json()).data.summary.doctorName, 'Dr. A B');

        const again = await call('POST', `/admissions/${UID(4)}/discharge`, body);

        assert.equal(again.status, 409);
        assert.equal(calls.summaries, 1, 'no second summary');
    } finally { await server.close(); }
});

// ---- Insurance ------------------------------------------------------------------------------------

const MANAGER = [['insurance:read'], ['insurance:manage']];

function policyRow(overrides = {}) {
    return {
        id: UID(2), patientId: UID(3), providerId: UID(4), policyNumber: 'POL-1', memberId: 'M1', planName: 'Plan', policyholderName: 'Holder', relationship: 'SELF',
        validFrom: new Date('2020-01-01'), validTo: new Date(Date.now() + 365 * 86400000), sumInsured: 500000, coverageLimit: 300000, isPrimary: true, isActive: true, status: 'ACTIVE',
        patient: { id: UID(3), uhid: 'U', firstName: 'A', lastName: 'B' }, provider: { id: UID(4), name: 'Demo Insurer', code: 'DI' },
        verifications: [], preAuthorizations: [], claims: [], documents: [], ...overrides
    };
}

test('insurance: policy registration validates dates, amounts and provider', async () => {
    let created = null;
    const fake = {
        patient: { findUnique: async () => ({ id: UID(3), archivedAt: null }) },
        insuranceProvider: { findUnique: async () => ({ id: UID(4), isActive: true }) },
        patientInsurance: { create: async ({ data }) => { created = data; return { id: UID(2) }; }, findUnique: async () => policyRow() },
        insuranceClaim: { groupBy: async () => [] }
    };
    const { server, call } = await boot(makeUser('ACC', MANAGER), fake);
    const base = { patientId: UID(3), providerId: UID(4), policyNumber: 'POL-1', policyholderName: 'Holder', relationship: 'SELF', sumInsured: 500000, coverageAmount: 300000 };

    try {
        assert.equal((await call('POST', '/insurance/policies', { ...base, validFrom: '2026-06-01', validTo: '2026-01-01' })).status, 400, 'expiry before start');
        assert.equal((await call('POST', '/insurance/policies', { ...base, coverageAmount: 600000 })).status, 400, 'coverage above sum insured');
        assert.equal((await call('POST', '/insurance/policies', { ...base, relationship: 'COUSIN' })).status, 400, 'unknown relationship');
        assert.equal(created, null, 'nothing was saved for invalid input');

        const ok = await call('POST', '/insurance/policies', base);
        const body = await ok.json();

        assert.equal(ok.status, 201);
        assert.equal(created.coverageLimit, 300000);
        assert.equal(body.data.remainingCoverage, 300000);
    } finally { await server.close(); }
});

test('insurance: eligibility is recorded as a staff entry, not a live insurer check', async () => {
    let saved = null;
    const fake = {
        patientInsurance: { findUnique: async () => policyRow() },
        insuranceVerification: { create: async ({ data }) => { saved = data; return { id: UID(5), verifiedAt: new Date() }; } },
        insuranceClaim: { groupBy: async () => [] }
    };
    const { server, call } = await boot(makeUser('ACC', MANAGER), fake);

    try {
        const res = await call('POST', `/insurance/policies/${UID(2)}/verifications`, { isPolicyValid: true, coverageAvailable: true, isEligible: true, notes: 'Confirmed by phone' });
        const body = await res.json();

        assert.equal(res.status, 201);
        assert.equal(saved.verifiedById, UID(1));
        assert.match(body.data.note, /not a live check/i);
        assert.equal(body.data.systemCheck.policyStatus, 'ACTIVE');
    } finally { await server.close(); }
});

function preAuthRow(status = 'DRAFT') {
    return {
        id: UID(6), preAuthNumber: 'PA-1', status, patientId: UID(3), patientInsuranceId: UID(2), admissionId: null, requestedTreatment: 'Knee surgery',
        estimatedCost: 200000, requestedAmount: 150000, approvedAmount: null, authorizationReference: null, requestedAt: new Date(), decidedAt: null, decisionNotes: null,
        patient: { id: UID(3), uhid: 'U', firstName: 'A', lastName: 'B' }, patientInsurance: { policyNumber: 'POL-1', provider: { id: UID(4), name: 'Demo Insurer' } }, admission: null, events: [], documents: []
    };
}

test('pre-authorization: creation rules and the status flow', async () => {
    let row = preAuthRow('DRAFT');
    const events = [];
    const fake = {
        patientInsurance: { findFirst: async () => policyRow() },
        preAuthorization: {
            create: async ({ data }) => { row = preAuthRow('DRAFT'); events.push(data.events.create.status); return { id: UID(6) }; },
            findUnique: async () => row,
            updateMany: async ({ where, data }) => { if (where.status !== row.status) return { count: 0 }; row = { ...row, ...data }; return { count: 1 }; }
        },
        preAuthEvent: { create: async ({ data }) => { events.push(data.status); } }
    };
    const { server, call } = await boot(makeUser('ACC', MANAGER), fake);
    const make = extra => call('POST', '/insurance/preauths', { patientId: UID(3), patientInsuranceId: UID(2), requestedTreatment: 'Knee surgery', estimatedCost: 200000, requestedAmount: 150000, ...extra });

    try {
        assert.equal((await make({ requestedAmount: 250000 })).status, 400, 'cannot request more than the estimate');
        assert.equal((await make()).status, 201);

        const move = (status, extra = {}) => call('POST', `/insurance/preauths/${UID(6)}/status`, { status, ...extra });

        assert.equal((await move('APPROVED', { authorizationReference: 'AUTH-1' })).status, 409, 'cannot approve a draft');
        assert.equal((await move('SUBMITTED')).status, 200);
        assert.equal((await move('APPROVED')).status, 400, 'approval needs the insurer reference');
        assert.equal((await move('PARTIALLY_APPROVED', { authorizationReference: 'AUTH-1', approvedAmount: 150000 })).status, 400, 'partial must be less than requested');
        assert.equal((await move('REJECTED')).status, 400, 'rejection needs a reason');

        const approved = await move('APPROVED', { authorizationReference: 'AUTH-1', approvedAmount: 150000 });

        assert.equal(approved.status, 200);
        assert.equal(row.status, 'APPROVED');
        assert.equal(row.authorizationReference, 'AUTH-1');
        assert.ok(row.decidedAt instanceof Date);
        assert.equal((await move('REJECTED', { note: 'changed mind' })).status, 409, 'a decision is final');
        assert.deepEqual(events, ['DRAFT', 'SUBMITTED', 'APPROVED'], 'every change is in the history');
    } finally { await server.close(); }
});

// A claim, its policy and invoice, shared by the claim tests.
function claimWorld({ claim = {}, invoice = {}, existingClaimed = 0, otherApproved = 0 } = {}) {
    const state = { claim: { id: UID(7), claimNumber: 'CLM-1', patientInsuranceId: UID(2), invoiceId: UID(8), admissionId: null, preAuthorizationId: null, claimedAmount: 100000, approvedAmount: null, status: 'DRAFT', submittedAt: null, decidedAt: null, settledAt: null, rejectionReason: null, settlementReference: null, amountReceived: 0, notes: null, createdAt: new Date(), ...claim }, events: [], settlements: [], payments: [], invoice: { id: UID(8), patientId: UID(3), status: 'ISSUED', invoiceNumber: 'INV-1', total: 120000, amountPaid: 0, ...invoice } };
    const full = () => ({
        ...state.claim,
        patientInsurance: { ...policyRow(), policyNumber: 'POL-1' }, invoice: state.invoice, admission: null, preAuthorization: null,
        events: [], settlements: state.settlements.map(item => ({ ...item, recordedBy: null })), documents: []
    });
    const fake = {
        $executeRawUnsafe: async () => 0, // write locks (utils/locks.js)
        $transaction: async fn => fn(fake),
        patientInsurance: { findUnique: async () => policyRow() },
        invoice: {
            findUnique: async () => state.invoice,
            update: async ({ data }) => { state.invoice = { ...state.invoice, ...data }; }
        },
        insuranceClaim: {
            findUnique: async () => full(),
            aggregate: async () => ({ _sum: { claimedAmount: existingClaimed } }),
            groupBy: async () => (otherApproved ? [{ patientInsuranceId: UID(2), _sum: { approvedAmount: otherApproved } }] : []),
            create: async ({ data }) => { state.events.push(data.events.create.status); state.claim = { ...state.claim, ...data, id: UID(7), status: 'DRAFT', approvedAmount: null, amountReceived: 0 }; return { id: UID(7) }; },
            update: async ({ data }) => { state.claim = { ...state.claim, ...data }; }
        },
        insuranceClaimEvent: { create: async ({ data }) => { state.events.push(data.status); } },
        insuranceSettlement: {
            findUnique: async ({ where }) => state.settlements.find(item => item.transactionReference === where.claimId_transactionReference.transactionReference) || null,
            create: async ({ data }) => { state.settlements.push({ id: UID(9), ...data }); }
        },
        payment: { create: async ({ data }) => { const row = { id: UID(12), ...data }; state.payments.push(row); return row; } }
    };

    return { fake, state };
}

test('claim: creation checks the policy, the invoice owner, and the unclaimed balance', async () => {
    let world = claimWorld();
    let ctx = await boot(makeUser('ACC', MANAGER), world.fake);
    const make = extra => ctx.call('POST', '/insurance/claims', { patientInsuranceId: UID(2), invoiceId: UID(8), claimedAmount: 100000, ...extra });

    try {
        assert.equal((await make()).status, 201);
        assert.equal(world.state.events[0], 'DRAFT');
        assert.equal((await make({ claimedAmount: 0 })).status, 400);
        assert.equal((await make({ claimedAmount: 130000 })).status, 409, 'more than the invoice');
    } finally { await ctx.server.close(); }

    world = claimWorld({ invoice: { patientId: UID(99) } });
    ctx = await boot(makeUser('ACC', MANAGER), world.fake);
    assert.equal((await make()).status, 400, 'invoice belongs to another patient');
    await ctx.server.close();

    world = claimWorld({ invoice: { status: 'PAID' } });
    ctx = await boot(makeUser('ACC', MANAGER), world.fake);
    assert.equal((await make()).status, 409, 'invoice already paid');
    await ctx.server.close();

    world = claimWorld({ existingClaimed: 60000 });
    ctx = await boot(makeUser('ACC', MANAGER), world.fake);
    assert.equal((await make({ claimedAmount: 70000 })).status, 409, 'part of the invoice is already claimed');
    await ctx.server.close();
});

test('claim: status changes follow the allowed flow and enforce the amount rules', async () => {
    const world = claimWorld();
    const { server, call } = await boot(makeUser('ACC', MANAGER), world.fake);
    const move = (status, extra = {}) => call('POST', `/insurance/claims/${UID(7)}/status`, { status, ...extra });

    try {
        assert.equal((await move('SUBMITTED')).status, 409, 'draft cannot jump to submitted');
        assert.equal((await move('READY_FOR_SUBMISSION')).status, 200);
        assert.equal((await move('SUBMITTED')).status, 200);
        assert.ok(world.state.claim.submittedAt instanceof Date);
        assert.equal((await move('UNDER_REVIEW')).status, 200);
        assert.equal((await move('QUERY_RAISED', { note: 'Need discharge card' })).status, 200);
        assert.equal((await move('SUBMITTED')).status, 200, 'a query can be answered by re-submitting');
        assert.equal((await move('REJECTED')).status, 400, 'rejection needs a reason');
        assert.equal((await move('APPROVED', { approvedAmount: 90000 })).status, 400, 'full approval must equal the claim');
        assert.equal((await move('PARTIALLY_APPROVED', { approvedAmount: 100000 })).status, 400, 'partial must be lower');
        assert.equal((await move('PARTIALLY_APPROVED', { approvedAmount: 0 })).status, 400);

        const partial = await move('PARTIALLY_APPROVED', { approvedAmount: 80000 });
        const body = await partial.json();

        assert.equal(partial.status, 200);
        assert.equal(body.data.approvedAmount, 80000);
        assert.equal(body.data.rejectedAmount, 20000);
        assert.equal(body.data.patientPayable, 40000, 'bill 120000 minus approved 80000');
        assert.equal(body.data.amountPending, 80000);
        assert.equal((await move('REJECTED', { rejectionReason: 'x' })).status, 409, 'a decision is final');
        assert.deepEqual(world.state.events, ['READY_FOR_SUBMISSION', 'SUBMITTED', 'UNDER_REVIEW', 'QUERY_RAISED', 'SUBMITTED', 'PARTIALLY_APPROVED']);
    } finally { await server.close(); }
});

test('claim: approval is capped by the remaining coverage of the policy', async () => {
    // Coverage 300000, 250000 already approved on other claims: only 50000 is left.
    const world = claimWorld({ claim: { status: 'UNDER_REVIEW', claimedAmount: 100000 }, otherApproved: 250000 });
    const { server, call } = await boot(makeUser('ACC', MANAGER), world.fake);

    try {
        const res = await call('POST', `/insurance/claims/${UID(7)}/status`, { status: 'APPROVED', approvedAmount: 100000 });

        assert.equal(res.status, 409);
        assert.match((await res.json()).message, /remaining coverage/i);
    } finally { await server.close(); }
});

test('claim settlement: pending amount, duplicate references and invalid amounts are enforced', async () => {
    const world = claimWorld({ claim: { status: 'PARTIALLY_APPROVED', approvedAmount: 80000, claimedAmount: 100000 } });
    const { server, call } = await boot(makeUser('ACC', MANAGER), world.fake);
    const settle = body => call('POST', `/insurance/claims/${UID(7)}/settlements`, body);

    try {
        assert.equal((await settle({ amount: 0, transactionReference: 'T0' })).status, 400, 'zero is invalid');
        assert.equal((await settle({ amount: -5, transactionReference: 'T0' })).status, 400, 'negative is invalid');
        assert.equal((await settle({ amount: 80001, transactionReference: 'T0' })).status, 409, 'more than approved');
        assert.equal((await settle({ amount: 10.123, transactionReference: 'T0' })).status, 400, 'more than two decimals');
        assert.equal(world.state.settlements.length, 0, 'nothing recorded for invalid amounts');

        const first = await settle({ amount: 30000, transactionReference: 'UTR-1', paymentMode: 'NEFT' });
        const firstBody = await first.json();

        assert.equal(first.status, 201);
        assert.equal(world.state.payments[0].method, 'INSURANCE', 'also posted to the invoice');
        assert.equal(Number(world.state.invoice.amountPaid), 30000);
        assert.equal(firstBody.data.amountReceived, 30000);
        assert.equal(firstBody.data.amountPending, 50000);
        assert.equal(firstBody.data.status, 'PARTIALLY_APPROVED');

        assert.equal((await settle({ amount: 30000, transactionReference: 'UTR-1' })).status, 409, 'duplicate transaction reference');
        assert.equal((await settle({ amount: 60000, transactionReference: 'UTR-2' })).status, 409, 'more than what is still pending');

        const last = await settle({ amount: 50000, transactionReference: 'UTR-2' });
        const lastBody = await last.json();

        assert.equal(last.status, 201);
        assert.equal(lastBody.data.status, 'SETTLED');
        assert.equal(lastBody.data.amountPending, 0);
        assert.ok(world.state.claim.settledAt instanceof Date);
        assert.equal(Number(world.state.invoice.amountPaid), 80000);
        assert.equal((await settle({ amount: 1, transactionReference: 'UTR-3' })).status, 409, 'a settled claim takes no more money');
    } finally { await server.close(); }
});

test('claim settlement: an insurer payment cannot exceed the invoice balance', async () => {
    // The patient already paid most of the invoice, so the invoice can only take 20000 more.
    const world = claimWorld({ claim: { status: 'APPROVED', approvedAmount: 100000, claimedAmount: 100000 }, invoice: { total: 120000, amountPaid: 100000, status: 'PARTIALLY_PAID' } });
    const { server, call } = await boot(makeUser('ACC', MANAGER), world.fake);

    try {
        const res = await call('POST', `/insurance/claims/${UID(7)}/settlements`, { amount: 50000, transactionReference: 'UTR-9' });

        assert.equal(res.status, 409);
        assert.match((await res.json()).message, /exceeds the outstanding balance/i);
        assert.equal(world.state.settlements.length, 0, 'no settlement without the matching payment');
        assert.equal(world.state.payments.length, 0);
    } finally { await server.close(); }
});

test('insurance: permissions separate viewing from managing, and the summary is computed from records', async () => {
    const fake = {
        patientInsurance: { findMany: async () => [{ status: 'ACTIVE', isActive: true, validFrom: null, validTo: new Date(Date.now() + 86400000) }, { status: 'ACTIVE', isActive: true, validFrom: null, validTo: new Date('2020-01-01') }, { status: 'CANCELLED', isActive: true, validFrom: null, validTo: null }] },
        insuranceClaim: {
            groupBy: async () => [{ status: 'SUBMITTED', _count: { _all: 2 } }, { status: 'UNDER_REVIEW', _count: { _all: 1 } }, { status: 'QUERY_RAISED', _count: { _all: 1 } }, { status: 'APPROVED', _count: { _all: 1 } }, { status: 'REJECTED', _count: { _all: 1 } }, { status: 'SETTLED', _count: { _all: 3 } }],
            findMany: async () => [{ approvedAmount: 50000, amountReceived: 20000 }, { approvedAmount: 10000, amountReceived: 0 }]
        },
        preAuthorization: { groupBy: async () => [{ status: 'SUBMITTED', _count: { _all: 2 } }, { status: 'MORE_INFO_REQUIRED', _count: { _all: 1 } }, { status: 'APPROVED', _count: { _all: 4 } }] }
    };

    let ctx = await boot(makeUser('REC', [['insurance:read']]), fake);
    const summary = await (await ctx.call('GET', '/insurance/summary')).json();

    assert.equal(summary.data.totalPolicies, 3);
    assert.equal(summary.data.activePolicies, 1, 'expired and cancelled policies are not active');
    assert.equal(summary.data.pendingPreAuthorizations, 3);
    assert.equal(summary.data.claimsSubmitted, 2);
    assert.equal(summary.data.claimsUnderReview, 2);
    assert.equal(summary.data.claimsApproved, 1);
    assert.equal(summary.data.claimsRejected, 1);
    assert.equal(summary.data.claimsSettled, 3);
    assert.equal(summary.data.pendingInsurancePayments, 40000);

    assert.equal((await ctx.call('POST', '/insurance/claims', {})).status, 403, 'read-only role cannot create');
    assert.equal((await ctx.call('POST', '/insurance/providers', { name: 'X' })).status, 403);
    await ctx.server.close();

    ctx = await boot(makeUser('NURSE', [['patients:read', 'ASSIGNED']]), fake);
    assert.equal((await ctx.call('GET', '/insurance/summary')).status, 403, 'no insurance permission, no access');
    await ctx.server.close();
});

// ---- Laboratory invoicing ------------------------------------------------

test('laboratory: summary calculates today lab revenue and order items can generate an invoice directly', async () => {
    const order = {
        id: UID(5),
        orderNumber: 'LAB-2026-0009',
        status: 'ORDERED',
        priority: 'ROUTINE',
        orderedAt: new Date(),
        completedAt: null,
        patientId: UID(6),
        appointmentId: null,
        patient: { id: UID(6), uhid: 'UHID-51', firstName: 'Asha', lastName: 'Rao', gender: 'FEMALE', dateOfBirth: new Date('1992-01-01') },
        orderedBy: null,
        samples: [],
        items: [
            {
                id: UID(7),
                status: 'ORDERED',
                price: 550,
                test: { id: UID(8), code: 'CBC', name: 'Complete Blood Count', unit: null, referenceRange: null, sampleType: 'Blood' },
                result: null,
                invoiceLines: []
            }
        ]
    };

    const invoices = [];
    const fake = {
        labOrder: {
            groupBy: async () => [{ status: 'ORDERED', _count: { _all: 1 } }],
            findFirst: async ({ where }) => (where.id === order.id ? order : null)
        },
        labTest: { count: async () => 12 },
        labResult: { count: async () => 3 },
        patient: { findUnique: async () => order.patient },
        labOrderItem: {
            findFirst: async ({ where }) => (where.id === UID(7) ? order.items[0] : null)
        },
        numberSequence: {
            upsert: async () => ({ lastValue: invoices.length + 1 })
        },
        invoiceLine: {
            findFirst: async ({ where }) => {
                const hit = order.items[0].invoiceLines[0];
                return hit && hit.labOrderItemId === where.labOrderItemId ? { id: UID(9) } : null;
            },
            findMany: async () => order.items[0].invoiceLines
        },
        invoice: {
            create: async ({ data }) => {
                const created = {
                    id: UID('a'),
                    invoiceNumber: data.invoiceNumber,
                    patientId: data.patientId,
                    appointmentId: data.appointmentId,
                    status: data.status,
                    issuedAt: data.issuedAt,
                    dueDate: data.dueDate,
                    subtotal: data.subtotal,
                    discount: data.discount,
                    tax: data.tax,
                    total: data.total,
                    amountPaid: 0,
                    patient: order.patient,
                    lines: data.lines.create.map((line, i) => ({ id: UID(i + 1), ...line })),
                    payments: []
                };
                invoices.push(created);
                order.items[0].invoiceLines.push({
                    ...created.lines[0],
                    invoiceId: created.id,
                    invoice: { id: created.id, invoiceNumber: created.invoiceNumber, status: created.status, total: created.total, amountPaid: 0, issuedAt: created.issuedAt }
                });
                return created;
            }
        }
    };

    const { server, call } = await boot(makeUser('HOSPITAL_ADMIN', [['lab:read'], ['lab:process']]), fake); // revenue totals are for the hospital head only

    try {
        const beforeSummary = await (await call('GET', '/lab/summary')).json();
        assert.equal(beforeSummary.data.revenueToday, 0);

        const invRes = await call('POST', `/lab/orders/${order.id}/invoice`, { itemId: UID(7) });
        assert.equal(invRes.status, 201);
        const invJson = await invRes.json();
        assert.equal(invJson.data.invoice.total, 550);
        assert.equal(invJson.data.order.unbilledCount, 0);
        assert.equal(invJson.data.order.items[0].invoiced, true);

        const dupRes = await call('POST', `/lab/orders/${order.id}/invoice`, { itemId: UID(7) });
        assert.equal(dupRes.status, 409);

        const afterSummary = await (await call('GET', '/lab/summary')).json();
        assert.equal(afterSummary.data.revenueToday, 550);
        assert.equal(afterSummary.data.invoicedTodayCount, 1);
    } finally {
        await server.close();
    }
});

test('dashboard printed tracking and appointment prescription sheet endpoints work cleanly', async () => {
    const printedLogs = [];
    const appointment = {
        id: UID('b'),
        appointmentNumber: 'APT-2026-0101',
        patientId: UID('c'),
        doctorId: UID('d'),
        status: 'SCHEDULED',
        scheduledStart: new Date(),
        reason: 'Fever with body ache',
        patient: {
            id: UID('c'),
            uhid: 'UHID-81',
            firstName: 'Ramesh',
            lastName: 'Patil',
            gender: 'MALE',
            dateOfBirth: new Date('1981-01-01'),
            allergies: 'NKDA'
        },
        doctor: {
            specialization: 'General Medicine',
            medicalRegistrationNumber: 'KMC-5511',
            employee: { firstName: 'Rajesh', lastName: 'Kulkarni' }
        }
    };

    const fake = {
        auditLog: {
            create: async ({ data }) => { printedLogs.push({ ...data, createdAt: new Date() }); return data; },
            findMany: async ({ where }) => {
                const allowed = where?.entityId?.in;
                return printedLogs.filter(row => row.action === 'DOCUMENT_PRINTED' && (!allowed || allowed.includes(row.entityId)));
            }
        },
        appointment: {
            findUnique: async ({ where }) => (where.id === appointment.id ? appointment : null)
        },
        prescription: { findFirst: async () => null },
        vitalSign: {
            findFirst: async () => ({
                recordedAt: new Date(),
                systolic: 126,
                diastolic: 82,
                pulse: 78,
                temperatureC: 37,
                spo2: 99,
                respiratoryRate: 18
            })
        }
    };

    const { server, call } = await boot(makeUser('RECEPTIONIST', [['appointments:read', 'ALL']]), fake);

    try {
        const sheetRes = await call('GET', `/appointments/${appointment.id}/prescription-sheet`);
        assert.equal(sheetRes.status, 200);
        const sheet = await sheetRes.json();
        assert.equal(sheet.data.appointment.patient.firstName, 'Ramesh');
        assert.equal(sheet.data.vitals.systolic, 126);

        const markRes = await call('POST', '/dashboard/printed', { docKey: `appointment-rx:${appointment.id}`, label: 'Prescription · Ramesh Patil' });
        assert.equal(markRes.status, 200);

        const lookupRes = await call('GET', `/dashboard/printed?keys=appointment-rx:${appointment.id},missing:1`);
        assert.equal(lookupRes.status, 200);
        const lookup = await lookupRes.json();
        assert.ok(lookup.data.printed[`appointment-rx:${appointment.id}`]);
        assert.equal(lookup.data.printed['missing:1'], undefined);
    } finally {
        await server.close();
    }
});

test('laboratory: collected sample shows sample status immediately and advances to report ready after 30 min', async () => {
    const freshCollectedAt = new Date(Date.now() - 5 * 60 * 1000);
    const readyCollectedAt = new Date(Date.now() - 31 * 60 * 1000);
    const updatedOrders = [];

    const makeOrderRow = (id, collectedAt, status = 'SAMPLE_COLLECTED') => ({
        id,
        orderNumber: 'LAB-2026-0099',
        status,
        priority: 'ROUTINE',
        orderedAt: new Date(Date.now() - 40 * 60 * 1000),
        completedAt: status === 'COMPLETED' ? new Date(collectedAt.getTime() + 30 * 60 * 1000) : null,
        patientId: UID('e'),
        patient: { id: UID('e'), uhid: 'UHID-99', firstName: 'Sita', lastName: 'Devi', gender: 'FEMALE', dateOfBirth: new Date('1990-01-01') },
        orderedBy: null,
        samples: [{ id: UID('f'), barcode: 'SMP-1', sampleType: 'Blood', collectedAt }],
        items: [{ id: UID(1), status, price: 300, test: { id: UID(2), code: 'CBC', name: 'CBC', unit: null, referenceRange: null, sampleType: 'Blood' }, result: null, invoiceLines: [] }]
    });

    const orders = [
        makeOrderRow(UID(3), freshCollectedAt),
        makeOrderRow(UID(4), readyCollectedAt)
    ];

    const fake = {
        $transaction: async fn => fn(fake),
        labOrder: {
            count: async () => orders.length,
            findMany: async ({ select } = {}) => {
                if (select?.samples) {
                    return orders.filter(row => row.samples[0].collectedAt <= new Date(Date.now() - 30 * 60 * 1000));
                }
                return orders;
            },
            update: async ({ where, data }) => {
                const target = orders.find(row => row.id === where.id);
                if (target) {
                    target.status = data.status;
                    target.completedAt = data.completedAt;
                    updatedOrders.push(where.id);
                }
                return target;
            }
        },
        labOrderItem: {
            updateMany: async ({ where, data }) => {
                const target = orders.find(row => row.id === where.orderId);
                if (target) target.items.forEach(item => { item.status = data.status; });
                return { count: 1 };
            }
        }
    };

    const { server, call } = await boot(makeUser('LAB_TECHNICIAN', [['lab:read'], ['lab:process']]), fake);

    try {
        const res = await call('GET', '/lab/orders');
        assert.equal(res.status, 200);
        const body = await res.json();

        assert.equal(updatedOrders.length, 1);
        assert.equal(updatedOrders[0], UID(4));

        const recent = body.data.find(row => row.id === UID(3));
        assert.equal(recent.sampleStatus, 'COLLECTED');
        assert.equal(recent.reportStatus, 'PENDING_TIMER');
        assert.ok(recent.remainingMinutes >= 24 && recent.remainingMinutes <= 26);

        const elapsed = body.data.find(row => row.id === UID(4));
        assert.equal(elapsed.sampleStatus, 'COLLECTED');
        assert.equal(elapsed.status, 'COMPLETED');
        assert.equal(elapsed.reportStatus, 'READY');
    } finally {
        await server.close();
    }
});

test('laboratory: multiple unbilled tests for a patient generate one consolidated invoice', async () => {
    const order = {
        id: UID(5),
        orderNumber: 'LAB-2026-0200',
        status: 'ORDERED',
        priority: 'ROUTINE',
        orderedAt: new Date(),
        completedAt: null,
        patientId: UID(6),
        appointmentId: null,
        patient: { id: UID(6), uhid: 'UHID-200', firstName: 'Kiran', lastName: 'Joshi', gender: 'MALE', dateOfBirth: new Date('1988-01-01') },
        orderedBy: null,
        samples: [],
        items: [
            { id: UID(7), status: 'ORDERED', price: 300, test: { id: UID(8), code: 'CBC', name: 'CBC', unit: null, referenceRange: null, sampleType: 'Blood' }, result: null, invoiceLines: [] },
            { id: UID(9), status: 'ORDERED', price: 700, test: { id: UID('a'), code: 'LIPID', name: 'Lipid Profile', unit: null, referenceRange: null, sampleType: 'Blood' }, result: null, invoiceLines: [] }
        ]
    };

    let createdInvoices = 0;
    const fake = {
        labOrder: {
            findFirst: async ({ where }) => (where.id === order.id ? order : null)
        },
        patient: { findUnique: async () => order.patient },
        labOrderItem: {
            findMany: async () => order.items.map(item => ({ ...item, order: { orderNumber: order.orderNumber } })),
            findFirst: async ({ where }) => order.items.find(item => item.id === where.id) || null
        },
        numberSequence: { upsert: async () => ({ lastValue: createdInvoices + 1 }) },
        invoiceLine: {
            findFirst: async () => null,
            findMany: async () => []
        },
        invoice: {
            create: async ({ data }) => {
                createdInvoices += 1;
                return {
                    id: UID('b'),
                    invoiceNumber: data.invoiceNumber,
                    patientId: data.patientId,
                    appointmentId: data.appointmentId,
                    status: data.status,
                    issuedAt: data.issuedAt,
                    dueDate: data.dueDate,
                    subtotal: data.subtotal,
                    discount: data.discount,
                    tax: data.tax,
                    total: data.total,
                    amountPaid: 0,
                    patient: order.patient,
                    lines: data.lines.create.map((line, i) => ({ id: UID(i + 1), ...line })),
                    payments: []
                };
            }
        }
    };

    const { server, call } = await boot(makeUser('LAB_TECHNICIAN', [['lab:read'], ['lab:process']]), fake);

    try {
        const res = await call('POST', `/lab/orders/${order.id}/invoice`, {});
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(createdInvoices, 1);
        assert.equal(body.data.invoice.lines.length, 2);
        assert.equal(body.data.invoice.total, 1000);
    } finally {
        await server.close();
    }
});

test('clinical staff (doctor/nurse) see lab report status and results without invoice visibility or invoice generation', async () => {
    const now = new Date();
    const order = {
        id: UID(1),
        orderNumber: 'LAB-2026-0999',
        status: 'COMPLETED',
        priority: 'ROUTINE',
        orderedAt: now,
        completedAt: now,
        patientId: UID(2),
        appointmentId: null,
        patient: { id: UID(2), uhid: 'MRN-STAFF-1', firstName: 'Rohan', lastName: 'Kulkarni', gender: 'MALE', dateOfBirth: '1991-03-14' },
        orderedBy: { employee: { firstName: 'Ananya', lastName: 'Sharma' } },
        samples: [{ id: UID(3), barcode: 'SMP-001', sampleType: 'Blood', collectedAt: new Date(now.getTime() - 40 * 60 * 1000) }],
        items: [{
            id: UID(4),
            status: 'COMPLETED',
            price: 450,
            test: { id: UID(5), code: 'CBC', name: 'Complete Blood Count', unit: 'g/dL', referenceRange: '12-16', sampleType: 'Blood' },
            result: {
                value: '13.8',
                unit: 'g/dL',
                referenceRange: '12-16',
                flag: 'NORMAL',
                remarks: 'Within normal limits',
                resultAt: now,
                verifiedAt: now
            },
            invoiceLines: [{
                invoiceId: UID(6),
                invoice: { id: UID(6), invoiceNumber: 'INV-2026-0777', status: 'ISSUED', total: 450, amountPaid: 0, issuedAt: now }
            }]
        }]
    };

    const fake = {
        labOrder: {
            count: async () => 1,
            findMany: async () => [order],
            findFirst: async () => order,
            groupBy: async () => [{ status: 'COMPLETED', _count: { _all: 1 } }]
        },
        labTest: { count: async () => 12 },
        labResult: { count: async () => 1 }
    };

    const doctor = makeUser('DOCTOR', [['lab:read', 'ASSIGNED'], ['lab:order', 'ASSIGNED']], { employeeId: UID(9) });
    const { server, call } = await boot(doctor, fake);

    try {
        const listRes = await call('GET', '/lab/orders');
        assert.equal(listRes.status, 200);
        const listBody = await listRes.json();
        const row = listBody.data[0];

        assert.equal(row.reportStatus, 'VERIFIED');
        assert.equal(row.items[0].result.value, '13.8');
        assert.equal(row.items[0].result.verified, true);
        assert.equal(row.invoice, null);
        assert.equal(row.totalAmount, null);
        assert.equal(row.unbilledAmount, null);
        assert.equal(row.unbilledCount, 0);
        assert.equal(row.items[0].invoice, null);
        assert.equal(row.items[0].price, null);

        const summaryRes = await call('GET', '/lab/summary');
        assert.equal(summaryRes.status, 200);
        const summaryBody = await summaryRes.json();
        assert.equal(summaryBody.data.verifiedReports, 1);
        assert.equal(summaryBody.data.revenueToday, null);

        const postInv = await call('POST', `/lab/orders/${order.id}/invoice`, {});
        assert.equal(postInv.status, 403);

        const getInv = await call('GET', `/lab/invoices/${UID(6)}`);
        assert.equal(getInv.status, 403);
    } finally {
        await server.close();
    }
});

test('pharmacy: bundle pack sizes convert received bundles and per-bundle purchase price to unit stock', async () => {
    const createdBatchCalls = [];
    const movements = [];
    const futureExpiry = new Date(Date.now() + 365 * 86400000);
    const medicine = {
        id: UID(1),
        name: 'Amoxicillin Syrup',
        genericName: 'Amoxicillin',
        strength: '100 ml',
        form: 'SYRUP',
        manufacturer: 'Cipla',
        sellingPrice: 80,
        packSize: 12,
        packUnit: 'Box',
        reorderLevel: 24,
        isActive: true,
        category: { id: UID(2), name: 'Antibiotics' },
        batches: []
    };

    const fake = {
        $transaction: async fn => fn(fake),
        medicine: {
            findUnique: async () => ({ id: medicine.id, isActive: true, packSize: medicine.packSize, packUnit: medicine.packUnit }),
            findMany: async () => [medicine]
        },
        medicineBatch: {
            findUnique: async () => null,
            create: async ({ data }) => {
                const row = { id: UID(3), ...data };
                createdBatchCalls.push(row);
                medicine.batches.push(row);
                return row;
            }
        },
        stockMovement: {
            create: async ({ data }) => {
                movements.push(data);
                return data;
            }
        }
    };

    const pharmacist = makeUser('PHARMACIST', [['pharmacy:read'], ['pharmacy:manage']], { id: UID(9) });
    const { server, call } = await boot(pharmacist, fake);

    try {
        const res = await call('POST', `/pharmacy/medicines/${medicine.id}/stock`, {
            batchNumber: 'SYR-BOX-01',
            expiryDate: futureExpiry.toISOString(),
            bundles: 3,
            unitsPerBundle: 12,
            pricePerBundle: 720
        });
        assert.equal(res.status, 201);
        assert.equal(createdBatchCalls[0].quantity, 36);
        assert.equal(createdBatchCalls[0].purchasePrice, 60);
        assert.equal(movements[0].quantityChange, 36);

        const listRes = await call('GET', '/pharmacy/medicines');
        assert.equal(listRes.status, 200);
        const listBody = await listRes.json();
        const item = listBody.data[0];
        assert.equal(item.stock, 36);
        assert.equal(item.packSize, 12);
        assert.equal(item.packUnit, 'Box');
        assert.equal(item.bundlesInStock, 3);
        assert.equal(item.looseUnitsInStock, 0);
        assert.equal(item.bundleSellingPrice, 960);
    } finally {
        await server.close();
    }
});

test('dashboard followups chart and staff doctor-followups divide patient follow-ups by doctor cleanly', async () => {
    const now = new Date();
    const todayDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const yesterday = new Date(todayDate.getTime() - 86400000);
    const tomorrow = new Date(todayDate.getTime() + 86400000);

    const docA = {
        id: UID(1),
        employeeCode: 'DOC-101',
        firstName: 'Meera',
        lastName: 'Deshpande',
        department: { id: UID(10), name: 'Cardiology' },
        doctor: { specialization: 'Cardiologist', opdRoom: 'OPD-1' }
    };
    const docB = {
        id: UID(2),
        employeeCode: 'DOC-102',
        firstName: 'Farhan',
        lastName: 'Qureshi',
        department: { id: UID(11), name: 'General Medicine' },
        doctor: { specialization: 'Physician', opdRoom: 'OPD-2' }
    };
    const patientA = { id: UID(3), uhid: 'MRN-F01', firstName: 'Sneha', lastName: 'Patil', phone: '9876543210' };
    const patientB = { id: UID(4), uhid: 'MRN-F02', firstName: 'Vikram', lastName: 'Singh', phone: '9876543211' };

    const appointments = [{
        id: UID(5),
        appointmentNumber: 'APT-2026-0091',
        type: 'FOLLOW_UP',
        status: 'SCHEDULED',
        scheduledStart: now,
        doctorId: docA.id,
        reason: 'BP review',
        notes: null,
        patient: patientA,
        doctor: { specialization: 'Cardiologist', employee: docA }
    }];
    const prescriptions = [{
        id: UID(6),
        prescriptionNumber: 'RX-2026-0092',
        followUpDate: tomorrow,
        doctorId: docA.id,
        diagnosis: 'Hypertension check',
        notes: null,
        patient: patientB,
        doctor: { specialization: 'Cardiologist', employee: docA }
    }];
    const discharges = [{
        id: UID(7),
        followUpDate: yesterday,
        dischargingDoctorId: docB.id,
        followUpInstructions: 'Suture inspection',
        finalDiagnosis: 'Post-op care',
        admission: { admissionNumber: 'ADM-2026-0010', patient: patientB },
        dischargingDoctor: { specialization: 'Physician', employee: docB }
    }];

    const fake = {
        appointment: {
            findMany: async ({ where }) => appointments.filter(item => !where.doctorId || item.doctorId === where.doctorId)
        },
        prescription: {
            findMany: async ({ where }) => prescriptions.filter(item => !where.doctorId || item.doctorId === where.doctorId)
        },
        dischargeSummary: {
            findMany: async ({ where }) => discharges.filter(item => !where.dischargingDoctorId || item.dischargingDoctorId === where.dischargingDoctorId)
        },
        employee: {
            findMany: async ({ where }) => [docA, docB].filter(doc => !where.id || doc.id === where.id)
        }
    };

    const admin = makeUser('HOSPITAL_ADMIN', [['patients:read', 'ALL'], ['doctors:read', 'ALL'], ['appointments:read', 'ALL']]);
    const adminServer = await boot(admin, fake);

    try {
        const dashRes = await adminServer.call('GET', '/dashboard/followups?days=14');
        assert.equal(dashRes.status, 200);
        const dash = await dashRes.json();

        assert.equal(dash.data.summary.total, 3);
        assert.equal(dash.data.summary.overdue, 1);
        assert.equal(dash.data.summary.today, 1);
        assert.equal(dash.data.summary.upcoming, 1);
        assert.equal(dash.data.byDay.length, 8);
        assert.equal(dash.data.byDoctor.length, 2);

        const meeraGroup = dash.data.byDoctor.find(item => item.doctorId === docA.id);
        assert.equal(meeraGroup.total, 2);
        assert.equal(meeraGroup.today, 1);
        assert.equal(meeraGroup.upcoming, 1);

        const farhanGroup = dash.data.byDoctor.find(item => item.doctorId === docB.id);
        assert.equal(farhanGroup.total, 1);
        assert.equal(farhanGroup.overdue, 1);

        const staffRes = await adminServer.call('GET', '/staff/doctor-followups?days=30');
        assert.equal(staffRes.status, 200);
        const staffBody = await staffRes.json();
        assert.equal(staffBody.data.byDoctor.length, 2);
    } finally {
        await adminServer.server.close();
    }

    const docUser = makeUser('DOCTOR', [['doctors:read', 'ALL'], ['appointments:read', 'ASSIGNED'], ['patients:read', 'ASSIGNED']], { employeeId: docB.id });
    const docServer = await boot(docUser, fake);

    try {
        const res = await docServer.call('GET', '/staff/doctor-followups');
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.data.summary.total, 1);
        assert.equal(body.data.byDoctor.length, 1);
        assert.equal(body.data.byDoctor[0].doctorId, docB.id);
    } finally {
        await docServer.server.close();
    }
});

test('dashboard notifications feed surfaces doctor critical alerts, waiting OPD, follow-ups and lab reports with proper scoping', async () => {
    const now = new Date();
    const todayDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const yesterday = new Date(todayDate.getTime() - 86400000);

    const docA = { id: UID(1), firstName: 'Meera', lastName: 'Deshpande' };
    const docB = { id: UID(2), firstName: 'Farhan', lastName: 'Qureshi' };
    const patA = { id: UID(3), uhid: 'MRN-N01', firstName: 'Sneha', lastName: 'Patil', phone: '9876543210' };
    const patB = { id: UID(4), uhid: 'MRN-N02', firstName: 'Vikram', lastName: 'Singh', phone: '9876543211' };

    const flags = [
        {
            id: UID(10),
            patientId: patA.id,
            assignedDoctorId: docA.id,
            condition: 'Chest pain',
            severity: 'CRITICAL',
            markedAt: now,
            resolvedAt: null,
            patient: patA,
            admission: { bedAllocations: [{ bed: { bedNumber: 'ICU-1', ward: { name: 'ICU' } } }] },
            assignedDoctor: { employee: docA },
            whatsappDeliveries: [{ status: 'SENT' }]
        },
        {
            id: UID(11),
            patientId: patB.id,
            assignedDoctorId: docB.id,
            condition: 'High fever',
            severity: 'WARNING',
            markedAt: now,
            resolvedAt: null,
            patient: patB,
            admission: { bedAllocations: [{ bed: { bedNumber: 'GW-2', ward: { name: 'General Ward' } } }] },
            assignedDoctor: { employee: docB },
            whatsappDeliveries: []
        }
    ];

    const appointments = [
        {
            id: UID(12),
            appointmentNumber: 'APT-N1',
            patientId: patA.id,
            doctorId: docA.id,
            type: 'CONSULTATION',
            status: 'CHECKED_IN',
            scheduledStart: now,
            reason: 'ECG check',
            patient: patA,
            doctor: { employee: docA }
        },
        {
            id: UID(13),
            appointmentNumber: 'APT-N2',
            patientId: patB.id,
            doctorId: docB.id,
            type: 'FOLLOW_UP',
            status: 'SCHEDULED',
            scheduledStart: now,
            reason: 'Routine check',
            patient: patB,
            doctor: { employee: docB }
        }
    ];

    const discharges = [{
        id: UID(14),
        followUpDate: yesterday,
        dischargingDoctorId: docA.id,
        followUpInstructions: 'Review BP',
        finalDiagnosis: 'Hypertension',
        admission: { admissionNumber: 'ADM-N1', patient: patA },
        dischargingDoctor: { employee: docA }
    }];

    const labOrders = [{
        id: UID(15),
        orderNumber: 'LAB-N1',
        priority: 'URGENT',
        status: 'COMPLETED',
        orderedAt: now,
        completedAt: now,
        orderedById: docA.id,
        patient: patA,
        items: [{ test: { name: 'Troponin I' }, result: { flag: 'HIGH', verifiedAt: now } }]
    }];

    const fake = {
        patientCriticalFlag: {
            findMany: async ({ where }) => {
                if (where.OR) return flags.filter(f => where.OR.some(cond => cond.assignedDoctorId && f.assignedDoctorId === cond.assignedDoctorId));
                return flags;
            }
        },
        appointment: {
            findMany: async ({ where }) => appointments.filter(a => (!where.doctorId || a.doctorId === where.doctorId) && (!where.type || a.type === where.type))
        },
        prescription: { findMany: async () => [] },
        dischargeSummary: {
            findMany: async ({ where }) => discharges.filter(d => !where.dischargingDoctorId || d.dischargingDoctorId === where.dischargingDoctorId)
        },
        employee: { findMany: async () => [docA, docB] },
        labOrder: {
            findMany: async ({ where }) => labOrders.filter(o => !where.OR || where.OR.some(cond => cond.orderedById && o.orderedById === cond.orderedById))
        }
    };

    const docUser = makeUser('DOCTOR', [
        ['critical:read', 'ASSIGNED'],
        ['appointments:read', 'ASSIGNED'],
        ['patients:read', 'ASSIGNED'],
        ['lab:read', 'ASSIGNED'],
        ['notifications:read', 'OWN']
    ], { employeeId: docA.id });
    const docServer = await boot(docUser, fake);

    try {
        const res = await docServer.call('GET', '/dashboard/notifications');
        assert.equal(res.status, 200);
        const body = await res.json();

        assert.equal(body.data.restricted, false);
        assert.equal(body.data.counts.critical, 1);
        assert.equal(body.data.counts.appointments, 1);
        assert.equal(body.data.counts.followups, 1);
        assert.equal(body.data.counts.lab, 1);
        assert.equal(body.data.items[0].category, 'CRITICAL');
        assert.ok(body.data.items.every(item => item.patientId === patA.id));
    } finally {
        await docServer.server.close();
    }

    const restricted = makeUser('PATIENT', []);
    const restrictedServer = await boot(restricted, fake);

    try {
        const res = await restrictedServer.call('GET', '/dashboard/notifications');
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.data.restricted, true);
        assert.deepEqual(body.data.items, []);
    } finally {
        await restrictedServer.server.close();
    }
});
