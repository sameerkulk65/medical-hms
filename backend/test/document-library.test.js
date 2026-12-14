// Document library (all patients' documents in one list), on the real application and a real temporary SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startRealApp } = require('./sqlite-app-helper');

let app;

test.before(async () => { app = await startRealApp(); });
test.after(async () => { if (app) await app.close(); });

const pdf = label => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n% ${label}\n%%EOF\n`);
const upload = (session, patientId, category, title, bytes) => session.call('POST', `/documents/patient/${patientId}?category=${category}&title=${encodeURIComponent(title)}`, bytes, { 'Content-Type': 'application/pdf', 'X-File-Name': `${title.replace(/\s+/g, '-')}.pdf` });

async function newPatient(admin, firstName, lastName) {
    const res = await admin.call('POST', '/patients', { firstName, lastName, gender: 'FEMALE', phone: '9876543210' });

    assert.equal(res.status, 201, res.text);

    return res.body.patient;
}

test('library lists documents of every patient, searchable by patient name and filterable by type', async () => {
    const admin = await app.admin();
    const asha = await newPatient(admin, 'Ashalibrary', 'Kulkarni');
    const ravi = await newPatient(admin, 'Ravilibrary', 'Patil');

    assert.equal((await upload(admin, asha.id, 'SCAN_REPORT', 'Chest scan', pdf('a'))).status, 201);
    assert.equal((await upload(admin, ravi.id, 'MEDICAL_REPORT', 'Blood summary', pdf('b'))).status, 201);

    const all = await admin.call('GET', '/documents/library?limit=50');

    assert.equal(all.status, 200, all.text);
    assert.ok(all.body.data.length >= 2);

    const byName = await admin.call('GET', '/documents/library?search=Ashalibrary');

    assert.equal(byName.body.data.length, 1);
    assert.equal(byName.body.data[0].patientName, 'Ashalibrary Kulkarni');
    assert.equal(byName.body.data[0].title, 'Chest scan');
    assert.ok(byName.body.data[0].patientUhid);

    const byType = await admin.call('GET', '/documents/library?category=MEDICAL_REPORT&search=Ravilibrary');

    assert.equal(byType.body.data.length, 1);
    assert.equal(byType.body.data[0].title, 'Blood summary');

    const none = await admin.call('GET', '/documents/library?category=SCAN_REPORT&search=Ravilibrary');

    assert.equal(none.body.data.length, 0);
    assert.equal((await admin.call('GET', '/documents/library?category=NOPE_TYPE')).status, 400);
});

test('library hides documents from a role with no document access and refuses anonymous callers', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin, 'Hiddenlibrary', 'Person');

    await upload(admin, patient.id, 'SCAN_REPORT', 'Private scan', pdf('c'));

    const anonymous = await fetch(`${app.server.base}/api/documents/library`);

    assert.ok([401, 403].includes(anonymous.status));

    const housekeeping = await app.signIn((await app.createUser({ role: 'HOUSEKEEPING' })).email);
    const denied = await housekeeping.call('GET', '/documents/library');

    assert.equal(denied.status, 403);
    assert.doesNotMatch(denied.text, /Private scan/);
});

test('library never lists a removed document, and only the current version of a replaced one', async () => {
    const admin = await app.admin();
    const patient = await newPatient(admin, 'Removedlibrary', 'Case');
    const first = (await upload(admin, patient.id, 'SCAN_REPORT', 'Old scan', pdf('d'))).body.data;
    const second = (await admin.call('POST', `/documents/${first.id}/replace?reason=Better%20scan`, pdf('e'), { 'Content-Type': 'application/pdf', 'X-File-Name': 'new.pdf' })).body.data;
    const listed = (await admin.call('GET', '/documents/library?search=Removedlibrary')).body.data;

    assert.deepEqual(listed.map(item => item.id), [second.id], 'only the newest version');

    assert.equal((await admin.call('DELETE', `/documents/${second.id}`, { reason: 'Uploaded by mistake' })).status, 200);
    assert.equal((await admin.call('GET', '/documents/library?search=Removedlibrary')).body.data.length, 0);
});
