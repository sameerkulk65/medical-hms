// End-to-end QA release regression checks against a real temporary SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startRealApp, uniq } = require('./sqlite-app-helper');

let app;

test.before(async () => {
    app = await startRealApp();
});

test.after(async () => {
    if (app) await app.close();
});

test('QA release regressions: pharmacy today sales/revenue, staff departments, RBAC scoping, and auto-resolved discharge alerts', async () => {
    const admin = await app.admin();
    const docA = await app.createDoctor();
    const docB = await app.createDoctor();
    const docASession = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: docA.id })).email);
    const docBSession = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: docB.id })).email);
    const hkSession = await app.signIn((await app.createUser({ role: 'HOUSEKEEPING' })).email);
    const labSession = await app.signIn((await app.createUser({ role: 'LAB_TECHNICIAN' })).email);
    const pharmSession = await app.signIn((await app.createUser({ role: 'PHARMACIST' })).email);

    // 1. Admin can add departments cleanly; non-admin is refused
    const deptName = `Orthopedic Care ${uniq('Dept')}`;
    const deptRes = await admin.call('POST', '/staff/departments', { name: deptName });
    assert.equal(deptRes.status, 201, deptRes.text);
    assert.equal(deptRes.body.data.name, deptName);
    assert.equal((await docASession.call('POST', '/staff/departments', { name: 'Blocked Dept' })).status, 403);

    // 2. Register patient + create medicine + issue & dispense Rx -> verifies pharmacy today sales/revenue + doctor IDOR cancel block
    const patRes = await admin.call('POST', '/patients', {
        firstName: 'Kavita',
        lastName: 'Deshmukh',
        dateOfBirth: '1991-04-14',
        gender: 'FEMALE',
        phone: '9876543210',
        email: `${uniq('kavita').toLowerCase()}@gmail.com`
    });
    assert.equal(patRes.status, 201, patRes.text);
    const patient = patRes.body.patient;

    const medRes = await admin.call('POST', '/pharmacy/medicines', {
        name: `Cefixime ${uniq('Med')}`,
        form: 'TABLET',
        packSize: 10,
        packUnit: 'Strip',
        sellingPrice: 12.5
    });
    assert.equal(medRes.status, 201, medRes.text);
    const med = medRes.body.data;

    const futureDate = new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10);
    assert.equal((await admin.call('POST', `/pharmacy/medicines/${med.id}/stock`, {
        batchNumber: uniq('BCH'),
        expiryDate: futureDate,
        bundles: 5,
        unitsPerBundle: 10,
        pricePerBundle: 80
    })).status, 201);

    // Admit patient under Doc A & mark critical, check Housekeeping PII hiding & Pharmacist/Lab follow-up scoping
    const wardCode = uniq('WQA');
    const ward = (await admin.call('POST', '/admissions/wards', { code: wardCode, name: `Ward ${wardCode}`, type: 'GENERAL' })).body.data;
    const bed = (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { roomNumber: '10', bedNumber: 'B1', dailyRate: 700 })).body.data;

    const admRes = await admin.call('POST', '/admissions', {
        patientId: patient.id,
        doctorId: docA.id,
        bedId: bed.id,
        reason: 'Observation'
    });
    assert.equal(admRes.status, 201, admRes.text);
    const admission = admRes.body.data;

    // Issue prescription by Doc A -> Doc B cannot cancel it
    const rxRes = await docASession.call('POST', '/pharmacy/prescriptions', {
        patientId: patient.id,
        diagnosis: 'Fever',
        items: [{ medicineId: med.id, dosage: '1 tab', frequency: 'BD', durationDays: 3, quantity: 6 }]
    });
    assert.equal(rxRes.status, 201, rxRes.text);
    assert.equal((await docBSession.call('POST', `/pharmacy/prescriptions/${rxRes.body.data.id}/cancel`, {})).status, 404);

    // Dispense and verify pharmacy summary today counters
    const dispRes = await pharmSession.call('POST', `/pharmacy/prescriptions/${rxRes.body.data.id}/dispense`, { allowPartial: false });
    assert.equal(dispRes.status, 201, dispRes.text);

    const sumRes = await pharmSession.call('GET', '/pharmacy/summary');
    assert.equal(sumRes.status, 200, sumRes.text);
    assert.ok(sumRes.body.data.salesTodayCount >= 1);
    assert.ok(sumRes.body.data.unitsSoldToday >= 6);
    assert.equal(sumRes.body.data.revenueToday, null, 'a pharmacist is not sent the revenue total');
    assert.ok((await admin.call('GET', '/pharmacy/summary')).body.data.revenueToday >= 75, 'the hospital head sees it');

    // Housekeeping sees bed status without occupant patient PII
    const hkWards = await hkSession.call('GET', '/admissions/wards');
    assert.equal(hkWards.status, 200);
    const hkBed = hkWards.body.data.find(w => w.id === ward.id).beds.find(b => b.id === bed.id);
    assert.equal(hkBed.status, 'OCCUPIED');
    assert.equal(hkBed.occupant, null);

    // Pharmacist & Lab Tech cannot receive any hospital-wide patient follow-ups
    const pharmFU = await pharmSession.call('GET', '/dashboard/followups?days=14');
    assert.ok(pharmFU.status === 403 || (pharmFU.status === 200 && pharmFU.body.data.items.length === 0));
    const labFU = await labSession.call('GET', '/dashboard/followups?days=14');
    assert.ok(labFU.status === 403 || (labFU.status === 200 && labFU.body.data.items.length === 0));

    // Lab Tech (lab:read ALL, reports:read ASSIGNED) can view LAB_DOCUMENT for a patient
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
    const docUpload = await fetch(`${app.server.base}/api/documents/patient/${patient.id}?category=LAB_DOCUMENT`, {
        method: 'POST',
        headers: {
            Cookie: admin.cookie,
            Authorization: `Bearer ${admin.token}`,
            'Content-Type': 'application/pdf',
            'X-File-Name': 'lab.pdf'
        },
        body: pdfBytes
    });
    assert.equal(docUpload.status, 201, await docUpload.text());
    const labDocs = await labSession.call('GET', `/documents/patient/${patient.id}`);
    assert.equal(labDocs.status, 200, labDocs.text);
    assert.ok(labDocs.body.data.some(d => d.category === 'LAB_DOCUMENT'));

    // Self-registered PATIENT account (0 permissions) cannot read/write /dashboard/printed
    const patEmail = `${uniq('selfpat').toLowerCase()}@gmail.com`;
    await fetch(`${app.server.base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Self Patient', email: patEmail, password: 'StrongPassword#123', confirmPassword: 'StrongPassword#123' })
    });
    const selfPat = await app.signIn(patEmail, 'StrongPassword#123');
    assert.equal((await selfPat.call('GET', '/dashboard/printed')).status, 403);
    assert.equal((await selfPat.call('POST', '/dashboard/printed', { docKey: 'test:1' })).status, 403);

    // Critical alert on admission resolves automatically on discharge
    const critRes = await admin.call('POST', '/critical', {
        admissionId: admission.id,
        condition: 'High Fever Monitoring',
        severity: 'WARNING'
    });
    assert.equal(critRes.status, 201, critRes.text);
    assert.match(critRes.body.message, /warning alert/i);

    const disRes = await admin.call('POST', `/admissions/${admission.id}/discharge`, {
        conditionAtDischarge: 'RECOVERED',
        finalDiagnosis: 'Viral Fever',
        treatmentSummary: 'Resolved',
        dischargingDoctorId: docA.id
    });
    assert.equal(disRes.status, 201, disRes.text);

    const openFlags = await admin.call('GET', `/critical?admissionId=${admission.id}&status=open`);
    assert.equal(openFlags.status, 200);
    assert.equal(openFlags.body.data.length, 0);
});
