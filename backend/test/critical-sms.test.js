// Critical patients and MSG91 SMS alerts, on the real application and a real temporary SQLite database.
// MSG91 itself is replaced by a small fake server on this computer: these tests prove the application's own logic
// (queueing, retries, failure handling, privacy of the message). They do NOT prove that a real MSG91 account accepts
// the request; that needs your credentials and DLT template (see docs/SMS_ALERTS.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startRealApp, uniq } = require('./sqlite-app-helper');

let app;
let fake;
let service;
const savedEnv = {};
const ENV = ['SMS_ENABLED', 'SMS_PROVIDER', 'MSG91_AUTH_KEY', 'MSG91_TEMPLATE_ID', 'MSG91_BASE_URL', 'MSG91_WEBHOOK_SECRET', 'SMS_MAX_ATTEMPTS', 'SMS_RETRY_MINUTES', 'SMS_TIMEOUT_MS', 'SMS_RESEND_COOLDOWN_MIN'];

// ---- a fake MSG91 -------------------------------------------------------------------------------------------

function startFake() {
    const state = { requests: [], script: [], fallback: { status: 200, body: { type: 'success', message: 'req-default' } }, delayMs: 0, counter: 0 };
    const server = http.createServer((req, res) => {
        let raw = '';

        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
            state.requests.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });

            const next = state.script.length ? state.script.shift() : state.fallback;
            const body = next.body === 'ok' ? { type: 'success', message: `req-${(state.counter += 1)}` } : next.body;
            const answer = () => { res.writeHead(next.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

            if (state.delayMs) setTimeout(answer, state.delayMs); else answer();
        });
    });

    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) })));
}

const OK = { status: 200, body: 'ok' };
const DOWN = { status: 503, body: { type: 'error', message: 'maintenance' } };
const REFUSED = { status: 200, body: { type: 'error', message: 'Template not approved for number 919000000000' } };

function configure(overrides = {}) {
    Object.assign(process.env, { SMS_ENABLED: 'true', SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'test-auth-key', MSG91_TEMPLATE_ID: 'tpl-123', MSG91_BASE_URL: fake.url, SMS_MAX_ATTEMPTS: '3', SMS_RETRY_MINUTES: '10,20', SMS_TIMEOUT_MS: '1000', SMS_RESEND_COOLDOWN_MIN: '0' }, overrides);
}

function unconfigure() {
    for (const key of ENV) delete process.env[key];
}

test.before(async () => {
    for (const key of ENV) savedEnv[key] = process.env[key];

    unconfigure();
    app = await startRealApp();
    fake = await startFake();
    service = require('../src/modules/sms/sms.service');
});

test.after(async () => {
    if (fake) await fake.close();
    if (app) await app.close();
    for (const key of ENV) { if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key]; }
});

// Each test starts clean: messages still waiting from an earlier test are closed, so they cannot be sent by this one.
test.beforeEach(async () => {
    fake.state.requests.length = 0;
    fake.state.script.length = 0;
    fake.state.delayMs = 0;
    fake.state.fallback = { status: 200, body: { type: 'success', message: 'req-default' } };
    unconfigure();
    await run(new Date(0)); // let any worker run that is still finishing
    await app.prisma.smsDelivery.updateMany({ where: { status: 'PENDING' }, data: { status: 'FAILED', nextRetryAt: null, lastError: 'closed by the test set-up' } });
});

// Runs the worker, waiting for a run that is already in progress (the application also starts one by itself).
async function run(now) {
    return waitFor(async () => { const result = await service.processDue(now ? { now } : {}); return result.skipped ? null : result; });
}

// ---- helpers --------------------------------------------------------------------------------------------------

async function waitFor(check, ms = 4000) {
    const end = Date.now() + ms;

    for (;;) {
        const value = await check();

        if (value) return value;
        if (Date.now() > end) throw new Error('Timed out waiting for the condition.');

        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

let wardCache;

async function patientInBed(admin, doctor, label = 'Crit') {
    const res = await admin.call('POST', '/patients', { firstName: label, lastName: uniq('Surname'), gender: 'FEMALE', phone: '9876543210' });

    assert.equal(res.status, 201, res.text);

    const patient = res.body.patient;

    if (!wardCache) {
        const code = uniq('CW');

        wardCache = (await admin.call('POST', '/admissions/wards', { code, name: `ICU ${code}`, type: 'ICU' })).body.data;
    }

    const bed = (await admin.call('POST', `/admissions/wards/${wardCache.id}/beds`, { bedNumber: uniq('B') })).body.data;
    const admission = await admin.call('POST', '/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: bed.id, reason: 'Observation' });

    assert.equal(admission.status, 201, admission.text);

    return { patient, admission: admission.body.data, bed };
}

const mark = (session, admissionId, extra = {}) => session.call('POST', '/critical', { admissionId, condition: 'Chest pain with low blood pressure', ...extra });
const latestSms = async flagId => app.prisma.smsDelivery.findFirst({ where: { criticalFlagId: flagId }, orderBy: { createdAt: 'desc' } });

// ---- Stage 2: critical flags ---------------------------------------------------------------------------------------

test('critical: marking, defaults, validation, one open flag per admission, and no phone number in any answer', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const { patient, admission } = await patientInBed(admin, doctor);

    assert.equal((await mark(admin, admission.id, { severity: 'INFO' })).status, 400, 'INFO is not a critical level');
    assert.equal((await mark(admin, admission.id, { condition: 'x' })).status, 400, 'a condition is needed');
    assert.equal((await mark(admin, admission.id, { surprise: 1 })).status, 400, 'unknown fields are refused');
    assert.equal((await mark(admin, '00000000-0000-4000-8000-000000000000')).status, 404);

    const first = await mark(admin, admission.id);

    assert.equal(first.status, 201, first.text);
    assert.equal(first.body.data.severity, 'CRITICAL', 'the default severity');
    assert.equal(first.body.data.doctor.id, doctor.id, 'the admitting doctor is the default');
    assert.match(first.body.data.doctor.name, /^Dr\. /);
    assert.equal(first.body.data.sms.status, 'NOT_CONFIGURED', 'SMS is off: the status is recorded, nothing is sent');
    assert.ok(!first.text.includes('9000000000'), 'the doctor\'s phone number is never returned');

    const again = await mark(admin, admission.id);

    assert.equal(again.status, 409, 'one open flag per admission');
    assert.equal(await app.prisma.patientCriticalFlag.count({ where: { admissionId: admission.id } }), 1);

    // the audit summary names the UHID, never the patient's name or the condition
    const audit = await app.prisma.auditLog.findFirst({ where: { action: 'CRITICAL_MARKED', entityId: first.body.data.id } });

    assert.ok(audit.summary.includes(patient.uhid));
    assert.ok(!audit.summary.includes(patient.lastName) && !audit.summary.includes('Chest pain'));

    // simultaneous requests: exactly one flag
    const second = await patientInBed(admin, doctor);
    const race = await Promise.all([1, 2, 3].map(() => mark(admin, second.admission.id)));

    assert.deepEqual(race.map(item => item.status).sort(), [201, 409, 409]);
});

test('critical: update severity and condition, resolve, and a resolved flag is history that cannot change', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const { admission } = await patientInBed(admin, doctor);
    const flag = (await mark(admin, admission.id)).body.data;

    const changed = await admin.call('PATCH', `/critical/${flag.id}`, { severity: 'WARNING', condition: 'Improving, still monitored' });

    assert.equal(changed.status, 200, changed.text);
    assert.equal(changed.body.data.severity, 'WARNING');
    assert.equal((await admin.call('PATCH', `/critical/${flag.id}`, {})).status, 400, 'nothing to change');
    assert.equal((await admin.call('PATCH', `/critical/${flag.id}`, { doctorId: doctor.id })).status, 400, 'the alerted doctor cannot be changed here');

    const resolved = await admin.call('POST', `/critical/${flag.id}/resolve`, { note: 'Stable for 24 hours' });

    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(resolved.body.data.resolved, true);
    assert.equal(resolved.body.data.resolutionNote, 'Stable for 24 hours');
    assert.equal((await admin.call('POST', `/critical/${flag.id}/resolve`, {})).status, 409, 'already resolved');
    assert.equal((await admin.call('PATCH', `/critical/${flag.id}`, { severity: 'CRITICAL' })).status, 409, 'resolved flags are not edited');

    // the database itself refuses to reopen, edit or delete it
    await assert.rejects(app.prisma.patientCriticalFlag.update({ where: { id: flag.id }, data: { resolvedAt: null, resolvedById: null } }));
    await assert.rejects(app.prisma.patientCriticalFlag.delete({ where: { id: flag.id } }));

    // a new flag can be raised afterwards: the earlier one stays as history
    assert.equal((await mark(admin, admission.id)).status, 201);
    assert.equal(await app.prisma.patientCriticalFlag.count({ where: { admissionId: admission.id } }), 2);
    assert.equal((await admin.call('GET', `/critical?status=resolved&admissionId=${admission.id}`)).body.data.length, 1);
    assert.equal((await admin.call('GET', `/critical?status=open&admissionId=${admission.id}`)).body.data.length, 1);
    assert.equal((await admin.call('GET', `/critical?status=all&admissionId=${admission.id}`)).body.data.length, 2);
});

test('critical: only admitted patients, active doctors, and the right people (doctor, nurse, administrator) may act', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const otherDoctor = await app.createDoctor();
    const nurseEmployee = await app.createNurse();
    const strayNurse = await app.createNurse();
    const doctorApi = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: doctor.id })).email);
    const otherDoctorApi = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: otherDoctor.id })).email);
    const nurseApi = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: nurseEmployee.id })).email);
    const strayApi = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: strayNurse.id })).email);
    const { admission } = await patientInBed(admin, doctor);
    const ward = wardCache;

    // the nurse is assigned to the ward
    assert.equal((await admin.call('POST', `/staff/nurses/${nurseEmployee.id}/wards`, { wardId: ward.id })).status, 201);

    // somebody else's patient, and a nurse with no ward, look like "not found"
    assert.equal((await mark(otherDoctorApi, admission.id)).status, 404);
    assert.equal((await mark(strayApi, admission.id)).status, 404);

    // a doctor may not pick a different doctor to alert; an administrator may
    assert.equal((await mark(doctorApi, admission.id, { doctorId: otherDoctor.id })).status, 403);

    // the nurse of the ward may mark; a nurse may not resolve
    const byNurse = await mark(nurseApi, admission.id);

    assert.equal(byNurse.status, 201, byNurse.text);
    assert.equal((await nurseApi.call('POST', `/critical/${byNurse.body.data.id}/resolve`, {})).status, 403, 'resolving is for doctors and administrators');
    assert.equal((await nurseApi.call('GET', '/critical')).body.data.length >= 1, true, 'she sees her ward\'s flags');
    assert.equal((await strayApi.call('GET', '/critical')).body.data.length, 0, 'the nurse with no ward sees none');
    assert.equal((await otherDoctorApi.call('GET', '/critical')).body.data.length, 0, 'another doctor sees none');
    assert.equal((await doctorApi.call('GET', '/critical')).body.data.length, 1);
    assert.equal((await strayApi.call('POST', `/critical/${byNurse.body.data.id}/resolve`, {})).status, 403);
    assert.equal((await otherDoctorApi.call('POST', `/critical/${byNurse.body.data.id}/resolve`, {})).status, 404, 'a doctor cannot even see another doctor\'s flag');

    // the patient's own doctor resolves it
    assert.equal((await doctorApi.call('POST', `/critical/${byNurse.body.data.id}/resolve`, { note: 'ok' })).status, 200);

    // an administrator may choose another doctor, who must be active
    assert.equal((await mark(admin, admission.id, { doctorId: otherDoctor.id })).body.data.doctor.id, otherDoctor.id);

    const inactive = await app.createDoctor();
    const second = await patientInBed(admin, doctor);

    await app.prisma.employee.update({ where: { id: inactive.id }, data: { status: 'INACTIVE' } });
    assert.equal((await mark(admin, second.admission.id, { doctorId: inactive.id })).status, 409);

    // a discharged patient cannot be marked
    await admin.call('POST', `/admissions/${second.admission.id}/discharge`, { finalDiagnosis: 'Well', treatmentSummary: 'Rest', conditionAtDischarge: 'RECOVERED', dischargingDoctorId: doctor.id });
    assert.equal((await mark(admin, second.admission.id)).status, 409);

    // no sign-in, no access
    const res = await fetch(`${app.server.base}/api/critical`);

    assert.equal(res.status, 401);
});

// ---- Stage 3: SMS ---------------------------------------------------------------------------------------------------

test('sms: an alert is sent to the doctor with only the UHID and place, and the attempt is recorded', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const { patient, admission } = await patientInBed(admin, doctor, 'Secretname');

    configure();
    fake.state.script.push(OK);

    const flag = (await mark(admin, admission.id, { condition: 'Secret diagnosis text' })).body.data;
    const row = await waitFor(async () => { const found = await latestSms(flag.id); return found && found.status === 'SENT' ? found : null; });

    assert.equal(fake.state.requests.length, 1);

    const request = fake.state.requests[0];

    assert.equal(request.url, '/api/v5/flow');
    assert.equal(request.headers.authkey, 'test-auth-key');
    assert.equal(request.body.template_id, 'tpl-123');
    assert.equal(request.body.recipients[0].mobiles, '919000000000', 'the country code is added');
    assert.equal(request.body.recipients[0].var1, patient.uhid);
    assert.match(request.body.recipients[0].var2, /bed/);

    const wire = JSON.stringify(request.body);

    assert.ok(!wire.includes('Secretname') && !wire.includes(patient.lastName), 'no patient name goes out by SMS');
    assert.ok(!wire.includes('Secret diagnosis'), 'no condition or diagnosis goes out by SMS');

    assert.equal(row.attempts, 1);
    assert.equal(row.providerMessageId, 'req-1');
    assert.ok(row.sentAt && !row.nextRetryAt && !row.lastError);
    assert.equal(row.toMasked, '******0000', 'only a masked number is kept');
    assert.ok(!JSON.stringify(row).includes('9000000000'));
    assert.ok(!row.template.includes('Secretname') && !row.template.includes('Secret diagnosis'));

    // the screens show the status, without any number
    const listed = (await admin.call('GET', `/critical?admissionId=${admission.id}`)).body.data[0];

    assert.equal(listed.sms.status, 'SENT');
    assert.equal(listed.sms.to, '******0000');
    assert.ok(!JSON.stringify(listed).includes('9000000000'));

    // audit trail: queued and sent, with no number and no name
    const actions = (await app.prisma.auditLog.findMany({ where: { entityId: row.id }, orderBy: { createdAt: 'asc' } })).map(item => item.action);

    assert.deepEqual(actions, ['SMS_QUEUED', 'SMS_SENT']);

    const all = (await app.prisma.auditLog.findMany({ where: { entityType: 'SmsDelivery' } })).map(item => item.summary).join(' ');

    assert.ok(!all.includes('9000000000') && !all.includes('test-auth-key'));
});

test('sms: a temporary failure is retried with growing waits, then sent; the same alert is never sent twice', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const { admission } = await patientInBed(admin, doctor);

    configure();
    fake.state.script.push(DOWN, DOWN, OK);

    const flag = (await mark(admin, admission.id)).body.data;
    const afterFirst = await waitFor(async () => { const found = await latestSms(flag.id); return found && found.attempts === 1 && found.status === 'PENDING' && found.lastError ? found : null; });

    assert.ok(afterFirst.nextRetryAt.getTime() - Date.now() > 8 * 60000, 'the first wait is about 10 minutes');
    assert.match(afterFirst.lastError, /busy or down/);
    assert.ok(!afterFirst.lastError.includes('test-auth-key'));

    // nothing is due yet: running the worker now sends nothing
    assert.deepEqual(await run(), { sent: 0, retried: 0, failed: 0, skipped: false });
    assert.equal(fake.state.requests.length, 1);

    // time passes: the second attempt fails too, with a longer wait
    const later = new Date(Date.now() + 11 * 60000);

    assert.equal((await run(later)).retried, 1);

    const afterSecond = await latestSms(flag.id);

    assert.equal(afterSecond.attempts, 2);
    assert.ok(afterSecond.nextRetryAt.getTime() - later.getTime() > 18 * 60000, 'the second wait is about 20 minutes');

    // third attempt succeeds
    assert.equal((await run(new Date(later.getTime() + 21 * 60000))).sent, 1);

    const done = await latestSms(flag.id);

    assert.equal(done.status, 'SENT');
    assert.equal(done.attempts, 3);
    assert.equal(fake.state.requests.length, 3);

    // nothing more is sent afterwards, and queueing the same alert again does not create a second one
    assert.equal((await run(new Date(Date.now() + 99 * 60000))).sent, 0);
    await service.queueAlert(flag.id);
    assert.equal(await app.prisma.smsDelivery.count({ where: { criticalFlagId: flag.id } }), 1, 'the idempotency key keeps it to one');

    const actions = (await app.prisma.auditLog.findMany({ where: { entityId: done.id }, orderBy: { createdAt: 'asc' } })).map(item => item.action);

    assert.deepEqual(actions, ['SMS_QUEUED', 'SMS_RETRY', 'SMS_RETRY', 'SMS_SENT']);
});

test('sms: a refusal is final, retries stop at the limit, and a timeout counts as a temporary failure', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();

    // refused by the provider (for example the template is not approved): no retry
    configure();
    fake.state.script.push(REFUSED);

    const refusedFlag = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const refused = await waitFor(async () => { const found = await latestSms(refusedFlag.id); return found && found.status === 'FAILED' ? found : null; });

    assert.equal(refused.attempts, 1);
    assert.match(refused.lastError, /refused/);
    assert.ok(!refused.lastError.includes('919000000000'), 'a number in the provider\'s wording is hidden');

    // always down: gives up after the maximum number of attempts
    configure({ SMS_MAX_ATTEMPTS: '2' });
    fake.state.fallback = DOWN;

    const downFlag = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;

    await waitFor(async () => { const found = await latestSms(downFlag.id); return found && found.attempts === 1 && found.status === 'PENDING' ? found : null; });
    assert.equal((await run(new Date(Date.now() + 11 * 60000))).failed, 1);

    const gaveUp = await latestSms(downFlag.id);

    assert.equal(gaveUp.status, 'FAILED');
    assert.equal(gaveUp.attempts, 2);
    assert.equal((await run(new Date(Date.now() + 99 * 60000))).sent, 0, 'a failed message is not tried again by itself');
    fake.state.fallback = { status: 200, body: { type: 'success', message: 'req-default' } };

    // the provider does not answer in time (timeout 1 second)
    configure();
    fake.state.delayMs = 1600;
    fake.state.script.push(OK);

    const slowFlag = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const slow = await waitFor(async () => { const found = await latestSms(slowFlag.id); return found && found.attempts === 1 && found.status === 'PENDING' && found.lastError ? found : null; }, 6000);

    assert.match(slow.lastError, /did not answer in time/);
});

test('sms: not configured, or no valid mobile number, is recorded and nothing is sent', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const noPhone = await app.createDoctor();

    // SMS switched off
    const off = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;

    assert.equal(off.sms.status, 'NOT_CONFIGURED');
    assert.match((await latestSms(off.id)).lastError, /switched off/);

    // switched on but missing the key
    configure({ MSG91_AUTH_KEY: '' });

    const noKey = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;

    assert.equal(noKey.sms.status, 'NOT_CONFIGURED');
    assert.match((await latestSms(noKey.id)).lastError, /MSG91_AUTH_KEY/);

    // fully configured, but the doctor's number is not a mobile number
    configure();
    await app.prisma.employee.update({ where: { id: noPhone.id }, data: { phone: '12345' } });

    const bad = (await mark(admin, (await patientInBed(admin, noPhone)).admission.id)).body.data;

    assert.equal(bad.sms.status, 'NO_MOBILE');
    assert.equal(bad.sms.to, '—');

    await run(new Date(Date.now() + 60 * 60000));
    assert.equal(fake.state.requests.length, 0, 'no request reached the provider');
});

test('sms: a flag resolved before the message goes out cancels it; an administrator can resend, others cannot', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const doctorApi = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: doctor.id })).email);
    const { admission } = await patientInBed(admin, doctor);

    // queued while the provider is "down", resolved, then the retry time arrives
    configure();
    fake.state.script.push(DOWN);

    const flag = (await mark(admin, admission.id)).body.data;

    await waitFor(async () => { const found = await latestSms(flag.id); return found && found.attempts === 1 && found.status === 'PENDING' ? found : null; });
    await admin.call('POST', `/critical/${flag.id}/resolve`, {});
    await run(new Date(Date.now() + 11 * 60000));

    const cancelled = await latestSms(flag.id);

    assert.equal(cancelled.status, 'FAILED');
    assert.match(cancelled.lastError, /resolved before the message was sent/);
    assert.equal(fake.state.requests.length, 1, 'no second request');
    assert.equal((await admin.call('POST', `/critical/${flag.id}/resend-sms`)).status, 409, 'a resolved flag is not alerted again');

    // an open flag: the doctor cannot resend, the administrator can, and the cooldown applies
    const other = await patientInBed(admin, doctor);

    fake.state.script.length = 0;
    fake.state.script.push(REFUSED, OK);

    const open = (await mark(admin, other.admission.id)).body.data;

    await waitFor(async () => (await latestSms(open.id)).status === 'FAILED');
    assert.equal((await doctorApi.call('POST', `/critical/${open.id}/resend-sms`)).status, 403);

    const again = await admin.call('POST', `/critical/${open.id}/resend-sms`);

    assert.equal(again.status, 202, again.text);

    const resent = await waitFor(async () => { const found = await latestSms(open.id); return found && found.status === 'SENT' ? found : null; });

    assert.equal(await app.prisma.smsDelivery.count({ where: { criticalFlagId: open.id } }), 2, 'the failed attempt stays on record');
    assert.ok(resent.idempotencyKey.endsWith(':2'));

    configure({ SMS_RESEND_COOLDOWN_MIN: '5' });

    const tooSoon = await admin.call('POST', `/critical/${open.id}/resend-sms`);

    assert.equal(tooSoon.status, 429, tooSoon.text);
    assert.equal(await app.prisma.smsDelivery.count({ where: { criticalFlagId: open.id } }), 2);
});

test('sms: delivery reports need the secret, update only a sent message, and never overwrite a final state', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const report = (body, query = '', headers = {}) => fetch(`${app.server.base}/api/sms/delivery-report${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    configure();
    fake.state.script.push(OK, OK);

    const first = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const sent = await waitFor(async () => { const found = await latestSms(first.id); return found && found.status === 'SENT' ? found : null; });

    // closed without a secret, and with the wrong one
    assert.equal((await report({ requestId: sent.providerMessageId, status: 'DELIVERED' }, '?token=anything')).status, 404);

    process.env.MSG91_WEBHOOK_SECRET = 'webhook-secret-1';

    assert.equal((await report({ requestId: sent.providerMessageId, status: 'DELIVERED' }, '?token=wrong-secret-1')).status, 404);
    assert.equal((await report({ requestId: sent.providerMessageId, status: 'DELIVERED' })).status, 404, 'no token at all');
    assert.equal((await report({ requestId: sent.providerMessageId, status: 'MAYBE' }, '?token=webhook-secret-1')).status, 400);
    assert.equal((await report({ requestId: sent.providerMessageId, status: 'DELIVERED' }, '', { 'x-webhook-token': 'webhook-secret-1' })).status, 200);
    assert.equal((await latestSms(first.id)).status, 'DELIVERED');
    assert.ok((await latestSms(first.id)).deliveredAt);

    // a later "failed" report cannot overwrite a delivered message; an unknown request id is ignored
    assert.equal((await report({ requestId: sent.providerMessageId, status: 'FAILED', error: 'late' }, '?token=webhook-secret-1')).status, 200);
    assert.equal((await latestSms(first.id)).status, 'DELIVERED');
    assert.equal((await report({ requestId: 'no-such-request', status: 'FAILED' }, '?token=webhook-secret-1')).status, 200);

    // a failure report for a message that was only handed to the provider
    const second = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const secondRow = await waitFor(async () => { const found = await latestSms(second.id); return found && found.status === 'SENT' ? found : null; });

    await report({ requestId: secondRow.providerMessageId, status: 'FAILED', error: 'Handset switched off' }, '?token=webhook-secret-1');

    const failed = await latestSms(second.id);

    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.lastError, 'Handset switched off');
});

test('sms: the status endpoint tells an administrator whether SMS is ready, without revealing any key', async () => {
    const admin = await app.admin();

    const off = await admin.call('GET', '/sms/status');

    assert.equal(off.body.data.ready, false);
    assert.match(off.body.data.problem, /switched off/);

    configure();

    const on = await admin.call('GET', '/sms/status');

    assert.equal(on.body.data.ready, true);
    assert.ok(!on.text.includes('test-auth-key') && !on.text.includes('tpl-123'));

    const nurse = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: (await app.createNurse()).id })).email);

    assert.equal((await nurse.call('GET', '/sms/status')).status, 403);
});
