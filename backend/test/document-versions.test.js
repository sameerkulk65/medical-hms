// Document replacement with version history, on the real application and a real temporary SQLite database.
// The rule being proved: a replacement never overwrites or deletes the earlier file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startRealApp, uniq } = require('./sqlite-app-helper');

let app;

test.before(async () => { app = await startRealApp(); });
test.after(async () => { if (app) await app.close(); });

const pdf = label => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n% ${label}\n%%EOF\n`);
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stored = key => path.join(process.env.DOCUMENT_STORAGE_DIR, key);
const storedFiles = () => fs.readdirSync(process.env.DOCUMENT_STORAGE_DIR, { recursive: true }).filter(name => /\.(pdf|jpg|png)$/.test(String(name)));

async function newPatient(admin) {
    const res = await admin.call('POST', '/patients', { firstName: 'Ver', lastName: 'Patient', gender: 'FEMALE', phone: '9876543210' });

    assert.equal(res.status, 201, res.text);

    return res.body.patient;
}

const upload = (session, patientId, bytes, query = '') => session.call('POST', `/documents/patient/${patientId}?category=SCAN_REPORT&title=Report${query}`, bytes, { 'Content-Type': 'application/pdf', 'X-File-Name': 'report.pdf' });
const replace = (session, id, bytes, reason = 'Corrected scan', type = 'application/pdf', name = 'report-v2.pdf') =>
    session.call('POST', `/documents/${id}/replace?reason=${encodeURIComponent(reason)}`, bytes, { 'Content-Type': type, 'X-File-Name': name });
const fileOf = async (session, id) => Buffer.from(await (await fetch(`${app.server.base}/api/documents/${id}/file`, { headers: { Authorization: `Bearer ${session.token}` } })).arrayBuffer());

test('replace: a new version is saved, the old file is kept untouched and stays readable, and the list shows the current one', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const v1Bytes = pdf('first scan');
    const v2Bytes = pdf('corrected scan');
    const first = (await upload(admin, patient.id, v1Bytes)).body.data;

    assert.equal(first.version, 1);
    assert.equal(first.current, true);

    const replaced = await replace(admin, first.id, v2Bytes, 'Scan was cut off');

    assert.equal(replaced.status, 201, replaced.text);

    const second = replaced.body.data;

    assert.equal(second.version, 2);
    assert.equal(second.replacesDocumentId, first.id);
    assert.equal(second.replaceReason, 'Scan was cut off');
    assert.equal(second.title, 'Report', 'the name carries over');
    assert.notEqual(second.id, first.id);

    // both rows and both files exist; the old file is byte for byte what was uploaded
    const rows = await app.prisma.document.findMany({ where: { id: { in: [first.id, second.id] } } });

    assert.equal(rows.length, 2);

    const oldRow = rows.find(row => row.id === first.id);
    const newRow = rows.find(row => row.id === second.id);

    assert.equal(oldRow.status, 'AVAILABLE', 'the old version is not removed');
    assert.equal(sha(fs.readFileSync(stored(oldRow.storageKey))), oldRow.sha256);
    assert.equal(oldRow.sha256, sha(v1Bytes));
    assert.equal(newRow.sha256, sha(v2Bytes));
    assert.notEqual(oldRow.storageKey, newRow.storageKey);

    // both versions can be downloaded
    assert.deepEqual(await fileOf(admin, first.id), v1Bytes);
    assert.deepEqual(await fileOf(admin, second.id), v2Bytes);

    // the list shows the current version only; the old one is still reachable with includeOld
    const current = (await admin.call('GET', `/documents/patient/${patient.id}`)).body.data;

    assert.deepEqual(current.map(item => item.id), [second.id]);
    assert.equal((await admin.call('GET', `/documents/patient/${patient.id}?includeOld=true`)).body.data.length, 2);

    // the checklist counts one document, not two
    assert.equal((await admin.call('GET', `/documents/patient/${patient.id}/summary`)).body.data.total, 1);

    // version history, asked from either version
    for (const id of [first.id, second.id]) {
        const history = (await admin.call('GET', `/documents/${id}/versions`)).body.data;

        assert.deepEqual(history.map(item => [item.version, item.current]), [[1, false], [2, true]]);
        assert.equal(history.find(item => item.isThis).id, id);
        assert.equal(history[1].replaceReason, 'Scan was cut off');
    }

    // access log: REPLACE on the old document, UPLOAD on the new one
    assert.equal(await app.prisma.documentAccessLog.count({ where: { documentId: first.id, action: 'REPLACE' } }), 1);
    assert.equal(await app.prisma.documentAccessLog.count({ where: { documentId: second.id, action: 'UPLOAD' } }), 1);
    assert.equal(await app.prisma.auditLog.count({ where: { action: 'DOCUMENT_REPLACE', entityId: second.id } }), 1);

    // the database refuses to make the old version current again, or to delete either
    await assert.rejects(app.prisma.patientDocument.update({ where: { documentId: first.id }, data: { supersededAt: null } }));
    await assert.rejects(app.prisma.patientDocument.delete({ where: { documentId: first.id } }));
});

test('replace: only the current version can be replaced; chains grow; bad requests change nothing', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const v1 = (await upload(admin, patient.id, pdf('one'))).body.data;
    const v2 = (await replace(admin, v1.id, pdf('two'))).body.data;

    assert.equal((await replace(admin, v1.id, pdf('late'))).status, 409, 'the old version was already replaced');

    const v3 = (await replace(admin, v2.id, pdf('three'), 'Second correction')).body.data;

    assert.equal(v3.version, 3);
    assert.deepEqual((await admin.call('GET', `/documents/${v1.id}/versions`)).body.data.map(item => item.version), [1, 2, 3]);

    // a bad request leaves the current version current and stores no new file
    const before = storedFiles().length;

    assert.equal((await replace(admin, v3.id, pdf('x'), 'ab')).status, 400, 'a reason of at least 3 characters');
    assert.equal((await replace(admin, v3.id, Buffer.from('not a pdf'), 'Valid reason')).status, 400, 'the content is checked like any upload');
    assert.equal((await replace(admin, v3.id, pdf('png?'), 'Valid reason', 'image/png', 'report.png')).status, 400, 'the declared type must match');
    assert.equal(storedFiles().length, before, 'no stray file was left behind');
    assert.equal((await app.prisma.patientDocument.findUnique({ where: { documentId: v3.id } })).supersededAt, null, 'still current');
    assert.equal((await replace(admin, '00000000-0000-4000-8000-000000000000', pdf('x'))).status, 404);

    // simultaneous replacements of the same version: exactly one wins, and the loser leaves no file
    const target = (await upload(admin, patient.id, pdf('race'))).body.data;
    const filesBefore = storedFiles().length;
    const race = await Promise.all([1, 2, 3].map(index => replace(admin, target.id, pdf(`racer ${index}`))));

    assert.deepEqual(race.map(item => item.status).sort(), [201, 409, 409]);
    assert.equal(storedFiles().length, filesBefore + 1, 'only the winner\'s file is stored');
    assert.equal(await app.prisma.patientDocument.count({ where: { replacesDocumentId: target.id } }), 1);

    // a removed document cannot be replaced
    const doomed = (await upload(admin, patient.id, pdf('doomed'))).body.data;

    assert.equal((await admin.call('DELETE', `/documents/${doomed.id}`, { reason: 'Wrong patient' })).status, 200);
    assert.equal((await replace(admin, doomed.id, pdf('again'))).status, 409);
});

test('replace: needs the same permission as uploading, for the same patient, and refusals are logged', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);
    const doc = (await upload(admin, patient.id, pdf('guarded'))).body.data;

    const accountant = await app.signIn((await app.createUser({ role: 'ACCOUNTANT' })).email);
    const doctorEmployee = await app.createDoctor();
    const strayDoctor = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: doctorEmployee.id })).email);
    const receptionist = await app.signIn((await app.createUser({ role: 'RECEPTIONIST' })).email);

    assert.equal((await replace(accountant, doc.id, pdf('a'))).status, 403, 'no document permission');
    assert.equal((await replace(strayDoctor, doc.id, pdf('b'))).status, 403, 'a doctor who is not this patient\'s doctor');
    assert.equal((await accountant.call('GET', `/documents/${doc.id}/versions`)).status, 403, 'version history needs read permission too');
    assert.ok(await app.prisma.documentAccessLog.count({ where: { documentId: doc.id, action: 'DENIED' } }) >= 2, 'refusals are on record');
    assert.equal(await app.prisma.patientDocument.count({ where: { replacesDocumentId: doc.id } }), 0);

    // a role that may upload for every patient may replace
    assert.equal((await replace(receptionist, doc.id, pdf('c'))).status, 201);

    // no sign-in, no replacing
    const res = await fetch(`${app.server.base}/api/documents/${doc.id}/replace?reason=abc`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'x.pdf' }, body: pdf('d') });

    assert.equal(res.status, 401);
});

test('replace: a discharge summary PDF follows the new version, and the old file is kept', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const patient = await newPatient(admin);
    const ward = (await admin.call('POST', '/admissions/wards', { code: uniq('VW'), name: `Ward ${uniq('v')}`, type: 'GENERAL' })).body.data;
    const bed = (await admin.call('POST', `/admissions/wards/${ward.id}/beds`, { bedNumber: 'V1' })).body.data;
    const admission = (await admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: bed.id, reason: 'Care' })).body.data;

    await admin.call('POST', `/admissions/${admission.id}/discharge`, { finalDiagnosis: 'Well', treatmentSummary: 'Rest', conditionAtDischarge: 'RECOVERED', dischargingDoctorId: doctor.id });

    const summaryPdf = await admin.call('POST', `/documents/patient/${patient.id}?category=DISCHARGE_SUMMARY&title=Summary&admissionId=${admission.id}`, pdf('summary one'), { 'Content-Type': 'application/pdf', 'X-File-Name': 's.pdf' });

    assert.equal(summaryPdf.status, 201, summaryPdf.text);
    assert.equal((await app.prisma.dischargeSummary.findUnique({ where: { admissionId: admission.id } })).pdfDocumentId, summaryPdf.body.data.id);

    const next = (await replace(admin, summaryPdf.body.data.id, pdf('summary two'), 'Signed copy')).body.data;

    assert.equal(next.admissionId, admission.id, 'the admission link carries over');
    assert.equal((await app.prisma.dischargeSummary.findUnique({ where: { admissionId: admission.id } })).pdfDocumentId, next.id, 'the summary now points at the new version');
    assert.equal((await app.prisma.document.findUnique({ where: { id: summaryPdf.body.data.id } })).status, 'AVAILABLE', 'the first PDF is still stored');
});

test('dynamic document categories: add, upload, filter, rename, remove and restore', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin);

    const added = await admin.call('POST', '/documents/categories', { label: 'Vaccination Card' });

    assert.equal(added.status, 201, added.text);
    const key = added.body.data.value;
    assert.ok(key.startsWith('CUSTOM_'));

    const uploaded = await admin.call(
        'POST',
        `/documents/patient/${patient.id}?category=${encodeURIComponent(key)}&title=Vaccine`,
        pdf('vax'),
        { 'Content-Type': 'application/pdf', 'X-File-Name': 'vax.pdf' }
    );

    assert.equal(uploaded.status, 201, uploaded.text);
    assert.equal(uploaded.body.data.category, key);
    assert.equal(uploaded.body.data.categoryLabel, 'Vaccination Card');

    const filtered = await admin.call('GET', `/documents/patient/${patient.id}?category=${encodeURIComponent(key)}`);

    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.data.length, 1);

    const otherList = await admin.call('GET', `/documents/patient/${patient.id}?category=OTHER`);

    assert.equal(otherList.status, 200);
    assert.equal(otherList.body.data.length, 0, 'custom category stays isolated from OTHER');

    const removed = await admin.call('DELETE', `/documents/categories/${encodeURIComponent(key)}`);

    assert.equal(removed.status, 200);

    const stillReadable = await admin.call('GET', `/documents/patient/${patient.id}?category=${encodeURIComponent(key)}`);

    assert.equal(stillReadable.status, 200);
    assert.equal(stillReadable.body.data.length, 1, 'removing a category keeps existing uploaded documents readable');

    const restored = await admin.call('PATCH', `/documents/categories/${encodeURIComponent(key)}`, { isActive: true, label: 'Immunization Record' });

    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.isActive, true);
    assert.equal(restored.body.data.label, 'Immunization Record');
});
