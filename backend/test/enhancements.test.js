// Tests for the enhancement pass that needs no database change: the two sign-in pages, the bed workflow with the
// Housekeeping role, the patient list filters, pharmacy categories and the new document categories.
// They run the real application on a real temporary SQLite database (see sqlite-app-helper.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startRealApp, uniq, PASSWORD } = require('./sqlite-app-helper');

let app;

test.before(async () => { app = await startRealApp(); });
test.after(async () => { if (app) await app.close(); });

async function newPatient(admin, label = 'Pat') {
    const res = await admin.call('POST', '/patients', { firstName: label, lastName: uniq('Test'), gender: 'FEMALE', phone: '9876543210' });

    assert.equal(res.status, 201, res.text);

    return res.body.patient;
}

function loginRaw(email, portal) {
    return fetch(`${app.server.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD, ...(portal ? { portal } : {}) })
    });
}

// ---- sign-in pages -------------------------------------------------------------------------------------

test('login pages: Admin accepts only administrators, Staff accepts only everyone else, and a wrong page reveals nothing', async () => {
    const hospitalAdmin = await app.createUser({ role: 'HOSPITAL_ADMIN' });
    const nurse = await app.createUser({ role: 'NURSE', employeeId: (await app.createNurse()).id });

    assert.equal((await loginRaw(hospitalAdmin.email, 'admin')).status, 200, 'an administrator on the Admin page');
    assert.equal((await loginRaw(nurse.email, 'staff')).status, 200, 'a nurse on the Staff page');

    const wrongAdmin = await loginRaw(hospitalAdmin.email, 'staff');
    const wrongStaff = await loginRaw(nurse.email, 'admin');
    const wrongPassword = await fetch(`${app.server.base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: nurse.email, password: 'Not-The-Password-1', portal: 'staff' })
    });

    assert.equal(wrongAdmin.status, 401);
    assert.equal(wrongStaff.status, 401);
    assert.deepEqual(await wrongAdmin.json(), await wrongPassword.json(), 'the answer is the same as for a wrong password');
    assert.equal(wrongAdmin.headers.get('set-cookie'), null, 'no session was started');

    // the refused attempts were recorded, and did not count towards the lock (only the real wrong password did)
    assert.equal((await app.prisma.userAccount.findUnique({ where: { email: nurse.email } })).failedLoginCount, 1);
    assert.ok(await app.prisma.auditLog.count({ where: { action: 'LOGIN_WRONG_PORTAL' } }) >= 2);

    // a client that sends no page choice keeps working as before
    assert.equal((await loginRaw(hospitalAdmin.email)).status, 200);
    assert.equal((await loginRaw(nurse.email)).status, 200);
    assert.equal((await loginRaw(nurse.email, 'unknown-page')).status, 400, 'only admin or staff are valid choices');
});

// ---- bed workflow -----------------------------------------------------------------------------------------

test('beds: admit makes Occupied, discharge makes Cleaning, only housekeeping or an administrator makes it Available again', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const nurseEmployee = await app.createNurse();
    const nurse = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: nurseEmployee.id })).email);
    const housekeeping = await app.signIn((await app.createUser({ role: 'HOUSEKEEPING' })).email);
    const code = uniq('BW');
    const ward = (await admin.call('POST', '/admissions/wards', { code, name: `Ward ${code}`, type: 'ICU' })).body.data;
    const bed = (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: 'B1' })).body.data;
    const other = (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: 'B2' })).body.data;
    const status = async id => (await app.prisma.bed.findUnique({ where: { id } })).status;
    const patient = await newPatient(admin);
    const second = await newPatient(admin);

    // admit: Occupied
    const admitted = await admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: bed.id, reason: 'Observation' });

    assert.equal(admitted.status, 201, admitted.text);
    assert.equal(await status(bed.id), 'OCCUPIED');

    // the bed map data shows who is in the bed and who the doctor is
    const wards = (await admin.call('GET', '/admissions/wards')).body.data;
    const occupied = wards.find(item => item.id === ward.id).beds.find(item => item.id === bed.id);

    assert.equal(occupied.occupant.patient.uhid, patient.uhid);
    assert.ok(occupied.occupant.doctor && occupied.occupant.admittedAt);

    // an occupied bed cannot be sent for cleaning, and the summary counts today's admission
    assert.equal((await admin.call('POST', `/admissions/beds/${bed.id}/request-cleaning`)).status, 409);

    const summary = (await admin.call('GET', '/admissions/summary')).body.data;

    assert.ok(summary.admittedToday >= 1);

    // discharge: Cleaning, and it cannot be given to a patient yet
    const discharged = await admin.call('POST', `/admissions/${admitted.body.data.id}/discharge`, {
        finalDiagnosis: 'Recovered', treatmentSummary: 'Rest', conditionAtDischarge: 'RECOVERED', dischargingDoctorId: doctor.id
    });

    assert.equal(discharged.status, 201, discharged.text);
    assert.equal(await status(bed.id), 'CLEANING');
    assert.equal((await admin.call('POST', '/admissions', { patientId: second.id, doctorId: doctor.id, bedId: bed.id, reason: 'x' })).status, 409, 'a bed being cleaned is not assignable');
    assert.ok((await admin.call('GET', '/admissions/summary')).body.data.cleaningBeds >= 1);

    // a nurse cannot make it Available, by either route
    assert.equal((await nurse.call('POST', `/admissions/beds/${bed.id}/mark-clean`)).status, 403);
    assert.equal((await nurse.call('PATCH', `/admissions/beds/${bed.id}/status`, { status: 'AVAILABLE' })).status, 403);
    assert.equal(await status(bed.id), 'CLEANING');

    // housekeeping can; the change is logged and audited
    const cleaned = await housekeeping.call('POST', `/admissions/beds/${bed.id}/mark-clean`);

    assert.equal(cleaned.status, 200, cleaned.text);
    assert.equal(await status(bed.id), 'AVAILABLE');
    assert.equal(await app.prisma.bedStatusLog.count({ where: { bedId: bed.id, fromStatus: 'CLEANING', toStatus: 'AVAILABLE' } }), 1);
    assert.equal(await app.prisma.auditLog.count({ where: { action: 'BED_CLEANED', entityId: bed.id } }), 1);
    assert.equal((await housekeeping.call('POST', `/admissions/beds/${bed.id}/mark-clean`)).status, 409, 'only a bed being cleaned can be marked clean');

    // an available bed is assignable again; nurses can ask for cleaning, housekeeping cannot, and an admin keeps full control
    assert.equal((await nurse.call('POST', `/admissions/beds/${other.id}/request-cleaning`)).status, 200);
    assert.equal(await status(other.id), 'CLEANING');
    assert.equal((await housekeeping.call('POST', `/admissions/beds/${bed.id}/request-cleaning`)).status, 403);
    assert.equal((await admin.call('POST', `/admissions/beds/${other.id}/mark-clean`)).status, 200);
    assert.equal((await admin.call('PATCH', `/admissions/beds/${other.id}/status`, { status: 'CLEANING' })).status, 200);
    assert.equal((await admin.call('PATCH', `/admissions/beds/${other.id}/status`, { status: 'AVAILABLE' })).status, 200, 'the general control still works for an administrator');
    assert.equal((await admin.call('POST', '/admissions', { patientId: second.id, doctorId: doctor.id, bedId: bed.id, reason: 'Again' })).status, 201);

    // housekeeping sees the bed map but no patient records
    assert.equal((await housekeeping.call('GET', '/admissions/wards')).status, 200);
    assert.equal((await housekeeping.call('GET', '/patients')).status, 403);
    assert.equal((await housekeeping.call('GET', '/admissions')).status, 403);
});

test('staff: a housekeeping login can be created for support staff only, and a registered nurse gets a generated ID', async () => {
    const admin = await app.admin();
    const registered = await admin.call('POST', '/staff', {
        employeeType: 'NURSE', firstName: 'Nina', lastName: uniq('Care'), email: `${uniq('n')}@hospital.test`, phone: '9876543210', gender: 'FEMALE',
        joiningDate: '2026-02-01', status: 'ACTIVE', availableShifts: ['MORNING', 'NIGHT'], nursingQualification: 'GNM'
    });

    assert.equal(registered.status, 201, registered.text);
    assert.match(registered.body.data.employeeCode, /^EMP-[0-9A-F]{10}$/, 'the staff ID is generated by the server');

    const support = await app.createEmployee('SUPPORT_STAFF');
    const login = await admin.call('POST', `/staff/${support.id}/account`, { role: 'HOUSEKEEPING' });

    assert.equal(login.status, 201, login.text);

    const receptionist = await app.createEmployee('RECEPTIONIST');
    const refused = await admin.call('POST', `/staff/${receptionist.id}/account`, { role: 'HOUSEKEEPING' });

    assert.equal(refused.status >= 400 && refused.status < 500, true, 'not for other kinds of staff');
    assert.equal(await app.prisma.userAccount.count({ where: { employeeId: receptionist.id } }), 0);
});

// ---- patient filters ---------------------------------------------------------------------------------------

test('patient filters: returning means an earlier completed visit; cancelled and no-show visits do not count; admitted is separate', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const day = -2 * 86400000;
    const appointment = (patient, status, offset = day) => app.prisma.appointment.create({
        data: {
            appointmentNumber: uniq('AP'), patientId: patient.id, doctorId: doctor.id, status,
            scheduledStart: new Date(Date.now() + offset), scheduledEnd: new Date(Date.now() + offset + 1800000)
        }
    });
    const ids = async filter => (await admin.call('GET', `/patients?limit=50&filter=${filter}`)).body.patients.map(item => item.id);

    const completedBefore = await newPatient(admin, 'Done');
    const cancelledOnly = await newPatient(admin, 'Cancelled');
    const noShowOnly = await newPatient(admin, 'NoShow');
    const completedToday = await newPatient(admin, 'Today');
    const firstTimeAdmitted = await newPatient(admin, 'FirstAdm');
    const returningAdmitted = await newPatient(admin, 'RetAdm');
    const oldStay = await newPatient(admin, 'OldStay');
    const plain = await newPatient(admin, 'Plain');

    await appointment(completedBefore, 'COMPLETED');
    await appointment(cancelledOnly, 'CANCELLED');
    await appointment(noShowOnly, 'NO_SHOW');
    await appointment(completedToday, 'COMPLETED', 60000);
    await appointment(returningAdmitted, 'COMPLETED');

    const code = uniq('PF');
    const ward = (await admin.call('POST', '/admissions/wards', { code, name: `Ward ${code}`, type: 'GENERAL' })).body.data;
    const bed = async number => (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: number })).body.data;
    const admit = async (patient, number) => {
        const res = await admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: (await bed(number)).id, reason: 'Care' });

        assert.equal(res.status, 201, res.text);

        return res.body.data;
    };

    await admit(firstTimeAdmitted, 'F1');
    await admit(returningAdmitted, 'F2');

    const stay = await admit(oldStay, 'F3');

    await admin.call('POST', `/admissions/${stay.id}/discharge`, { finalDiagnosis: 'Well', treatmentSummary: 'Rest', conditionAtDischarge: 'RECOVERED', dischargingDoctorId: doctor.id });
    await app.prisma.admission.update({ where: { id: stay.id }, data: { dischargedAt: new Date(Date.now() - 3 * 86400000) } });

    const returning = await ids('RETURNING');

    assert.ok(returning.includes(completedBefore.id), 'an earlier completed appointment');
    assert.ok(returning.includes(oldStay.id), 'an earlier finished stay');
    assert.ok(returning.includes(returningAdmitted.id), 'returning and admitted at once');
    assert.ok(!returning.includes(cancelledOnly.id), 'cancelled does not count');
    assert.ok(!returning.includes(noShowOnly.id), 'no-show does not count');
    assert.ok(!returning.includes(completedToday.id), 'a visit completed today is the current encounter');
    assert.ok(!returning.includes(firstTimeAdmitted.id) && !returning.includes(plain.id));

    const admitted = await ids('ADMITTED');

    assert.ok(admitted.includes(firstTimeAdmitted.id) && admitted.includes(returningAdmitted.id));
    assert.ok(!admitted.includes(oldStay.id) && !admitted.includes(plain.id) && !admitted.includes(completedBefore.id), 'only open admissions');

    const outpatients = await ids('OUTPATIENT');

    assert.ok(outpatients.includes(plain.id) && outpatients.includes(completedBefore.id));
    assert.ok(!outpatients.includes(firstTimeAdmitted.id) && !outpatients.includes(returningAdmitted.id));

    const all = await ids('ALL');

    assert.ok(all.length >= 8);
    assert.equal((await admin.call('GET', '/patients?filter=EVERYTHING')).status, 400);

    // a filter combines with search and keeps the paging total honest
    const searched = await admin.call('GET', `/patients?filter=ADMITTED&search=FirstAdm&limit=10`);

    assert.equal(searched.body.patients.length, 1);
    assert.equal(searched.body.pagination.total, 1);
});

// ---- pharmacy categories -----------------------------------------------------------------------------------

test('pharmacy: categories can be created, renamed and used as a filter; a duplicate name is refused', async () => {
    const admin = await app.admin();
    const cardiac = (await admin.call('POST', '/pharmacy/categories', { name: `Cardiac Medicines ${uniq('c')}` })).body.data;
    const diabetes = (await admin.call('POST', '/pharmacy/categories', { name: `Diabetes Medicines ${uniq('d')}` })).body.data;
    const add = (name, categoryId) => admin.call('POST', '/pharmacy/medicines', { name, form: 'TABLET', sellingPrice: 5, reorderLevel: 10, categoryId });

    assert.equal((await add('Atenolol', cardiac.id)).status, 201);
    assert.equal((await add('Metformin', diabetes.id)).status, 201);
    assert.equal((await add('Uncategorised', undefined)).status, 201);

    const names = async categoryId => (await admin.call('GET', `/pharmacy/medicines?categoryId=${categoryId}`)).body.data.map(item => item.name);

    assert.deepEqual(await names(cardiac.id), ['Atenolol']);
    assert.deepEqual(await names(diabetes.id), ['Metformin']);

    const renamed = await admin.call('PATCH', `/pharmacy/categories/${cardiac.id}`, { name: `Heart Medicines ${uniq('h')}` });

    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(await names(cardiac.id), ['Atenolol'], 'medicines stay in the renamed category');
    assert.ok(((await admin.call('GET', '/pharmacy/medicines?limit=50')).body.data.find(item => item.name === 'Atenolol')).category.name.startsWith('Heart'));

    const duplicate = await admin.call('PATCH', `/pharmacy/categories/${diabetes.id}`, { name: renamed.body.data.name });

    assert.ok([400, 409].includes(duplicate.status), duplicate.text);
    assert.equal((await admin.call('PATCH', `/pharmacy/categories/${'00000000-0000-4000-8000-000000000000'}`, { name: 'Nothing' })).status, 404);
    assert.equal((await admin.call('GET', '/pharmacy/medicines?categoryId=not-an-id')).status, 400);

    // an out-of-stock medicine shows as out of stock and counts in the summary
    const summary = (await admin.call('GET', '/pharmacy/summary')).body.data;

    assert.ok(summary.outOfStock >= 3);
});

// ---- documents --------------------------------------------------------------------------------------------

test('documents: scan reports, diagnosis reports and medical certificates can be uploaded and are listed as categories', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n');
    const upload = category => admin.call('POST', `/documents/patient/${patient.id}?category=${category}&title=${category}`, pdf, { 'Content-Type': 'application/pdf', 'X-File-Name': 'scan.pdf' });
    const categories = (await admin.call('GET', '/documents/categories')).body.data.map(item => item.value);

    for (const category of ['ADMISSION_CARD', 'DISCHARGE_CARD', 'PRESCRIPTION', 'LAB_DOCUMENT', 'SCAN_REPORT', 'DIAGNOSIS_REPORT', 'MEDICAL_CERTIFICATE', 'OTHER']) {
        assert.ok(categories.includes(category), `${category} is offered`);
        assert.equal((await upload(category)).status, 201, `${category} uploads`);
    }

    const list = (await admin.call('GET', `/documents/patient/${patient.id}?limit=20`)).body.data;

    assert.equal(list.length, 8);
    assert.equal((await upload('NOT_A_CATEGORY')).status >= 400, true);
});

// ---- document storage, batches and admission links (stage 1) ------------------------------------------------------

test('document storage: the start-up check creates and probes the folder, and reports one that cannot be used', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const service = require('../src/modules/documents/documents.service');
    const saved = process.env.DOCUMENT_STORAGE_DIR;
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-storage-check-'));

    try {
        process.env.DOCUMENT_STORAGE_DIR = path.join(base, 'new', 'documents');

        const created = await service.checkStorage();

        assert.equal(created.ok, true, 'a missing folder is created');
        assert.ok(fs.existsSync(created.root));
        assert.deepEqual(fs.readdirSync(created.root), [], 'the probe file is removed again');

        // a path below an ordinary FILE can never be a folder
        fs.writeFileSync(path.join(base, 'a-file'), 'x');
        process.env.DOCUMENT_STORAGE_DIR = path.join(base, 'a-file', 'documents');

        const broken = await service.checkStorage();

        assert.equal(broken.ok, false);
        assert.match(broken.message, /cannot be used/);

        process.env.DOCUMENT_STORAGE_DIR = path.join(base, 'OneDrive', 'documents');
        assert.match((await service.checkStorage()).warning, /cloud-synced/, 'a folder inside OneDrive is flagged');
    } finally {
        process.env.DOCUMENT_STORAGE_DIR = saved;
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test('documents: a batch of files is stored one by one, each with its own record and hash, and one bad file does not stop the rest', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const other = await newPatient(admin);
    const doctor = await app.createDoctor();
    const ward = (await admin.call('POST', '/admissions/wards', { code: uniq('DW'), name: `Ward ${uniq('d')}`, type: 'GENERAL' })).body.data;
    const bed = (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: 'D1' })).body.data;
    const admission = (await admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: bed.id, reason: 'Care' })).body.data;
    const make = label => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n% ${label}\n%%EOF\n`);
    const send = (target, bytes, extra = '') => admin.call('POST', `/documents/patient/${target}?category=SCAN_REPORT&title=batch${extra}`, bytes, { 'Content-Type': 'application/pdf', 'X-File-Name': 'page.pdf' });

    const results = [];

    for (const bytes of [make('one'), Buffer.from('not a pdf at all'), make('two'), make('three')]) results.push(await send(patient.id, bytes, `&admissionId=${admission.id}`));

    assert.deepEqual(results.map(item => item.status), [201, 400, 201, 201], 'the bad file is refused, the others are stored');

    const rows = await app.prisma.patientDocument.findMany({ where: { patientId: patient.id }, include: { document: true } });

    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => row.admissionId === admission.id), 'every file is linked to the admission');
    assert.equal(new Set(rows.map(row => row.document.storageKey)).size, 3, 'each file has its own random storage key');

    for (const row of rows) {
        const stored = fs.readFileSync(path.join(process.env.DOCUMENT_STORAGE_DIR, row.document.storageKey));

        assert.equal(crypto.createHash('sha256').update(stored).digest('hex'), row.document.sha256, 'the stored bytes match the recorded hash');
        assert.equal(row.document.storageProvider, 'local');
    }

    // an admission of another patient cannot be used as a link
    const wrong = await send(other.id, make('wrong'), `&admissionId=${admission.id}`);

    assert.ok(wrong.status >= 400 && wrong.status < 500, wrong.text);
    assert.equal(await app.prisma.patientDocument.count({ where: { patientId: other.id } }), 0);
});

test('admissions list: it can be limited to one patient, and a nurse still sees only her own ward', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const a = await newPatient(admin, 'ListA');
    const b = await newPatient(admin, 'ListB');
    const code = uniq('LW');
    const ward = (await admin.call('POST', '/admissions/wards', { code, name: `Ward ${code}`, type: 'GENERAL' })).body.data;
    const bed = async number => (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: number })).body.data;
    const admit = async (patient, number) => (await admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: (await bed(number)).id, reason: 'x' })).body.data;
    const first = await admit(a, 'L1');

    await admit(b, 'L2');

    const only = (await admin.call('GET', `/admissions?patientId=${a.id}`)).body.data;

    assert.deepEqual(only.map(item => item.id), [first.id]);
    assert.equal((await admin.call('GET', '/admissions?patientId=not-an-id')).status, 400);

    const nurseEmployee = await app.createNurse();
    const nurse = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: nurseEmployee.id })).email);

    assert.equal((await nurse.call('GET', `/admissions?patientId=${a.id}`)).body.data.length, 0, 'no ward assigned: nothing, even when asking for one patient');
});
