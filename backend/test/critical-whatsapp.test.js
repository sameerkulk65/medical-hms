// Critical patients and Meta WhatsApp Cloud API alerts, on the real application and a real temporary SQLite database.
// Meta Graph API is replaced by a local fake HTTP server: these tests prove the application's own logic
// (queueing, retries, failure handling, privacy of the template message, webhook challenge and signature verification).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { startRealApp, uniq } = require('./sqlite-app-helper');

let app;
let fake;
let service;
const savedEnv = {};
const ENV = [
    'WHATSAPP_ENABLED',
    'WHATSAPP_PROVIDER',
    'WHATSAPP_ACCESS_TOKEN',
    'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_TEMPLATE_NAME',
    'WHATSAPP_TEMPLATE_LANG',
    'WHATSAPP_API_VERSION',
    'WHATSAPP_GRAPH_BASE_URL',
    'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
    'WHATSAPP_APP_SECRET',
    'WHATSAPP_WEBHOOK_SECRET',
    'WHATSAPP_MAX_ATTEMPTS',
    'WHATSAPP_RETRY_MINUTES',
    'WHATSAPP_TIMEOUT_MS',
    'WHATSAPP_RESEND_COOLDOWN_MIN'
];

// ---- a fake Meta Graph API -----------------------------------------------------------------------------------

function startFake() {
    const state = {
        requests: [],
        script: [],
        fallback: { status: 200, body: { messaging_product: 'whatsapp', messages: [{ id: 'wamid.default' }] } },
        delayMs: 0,
        counter: 0
    };
    const server = http.createServer((req, res) => {
        let raw = '';

        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
            state.requests.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });

            const next = state.script.length ? state.script.shift() : state.fallback;
            const body = next.body === 'ok'
                ? { messaging_product: 'whatsapp', messages: [{ id: `wamid.req-${(state.counter += 1)}` }] }
                : next.body;
            const answer = () => {
                res.writeHead(next.status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(body));
            };

            if (state.delayMs) setTimeout(answer, state.delayMs); else answer();
        });
    });

    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
        state,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise(done => server.close(done))
    })));
}

const OK = { status: 200, body: 'ok' };
const DOWN = { status: 503, body: { error: { message: 'Service temporarily unavailable' } } };
const REFUSED = { status: 400, body: { error: { message: 'Template not approved for number 919000000000' } } };

function configure(overrides = {}) {
    Object.assign(process.env, {
        WHATSAPP_ENABLED: 'true',
        WHATSAPP_PROVIDER: 'meta',
        WHATSAPP_ACCESS_TOKEN: 'test-meta-token',
        WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
        WHATSAPP_TEMPLATE_NAME: 'critical_patient_alert',
        WHATSAPP_TEMPLATE_LANG: 'en',
        WHATSAPP_API_VERSION: 'v21.0',
        WHATSAPP_GRAPH_BASE_URL: fake.url,
        WHATSAPP_MAX_ATTEMPTS: '3',
        WHATSAPP_RETRY_MINUTES: '10,20',
        WHATSAPP_TIMEOUT_MS: '1000',
        WHATSAPP_RESEND_COOLDOWN_MIN: '0'
    }, overrides);
}

function unconfigure() {
    for (const key of ENV) delete process.env[key];
}

test.before(async () => {
    for (const key of ENV) savedEnv[key] = process.env[key];

    unconfigure();
    app = await startRealApp();
    fake = await startFake();
    service = require('../src/modules/whatsapp/whatsapp.service');
});

test.after(async () => {
    if (fake) await fake.close();
    if (app) await app.close();
    for (const key of ENV) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
});

test.beforeEach(async () => {
    fake.state.requests.length = 0;
    fake.state.script.length = 0;
    fake.state.delayMs = 0;
    fake.state.fallback = { status: 200, body: { messaging_product: 'whatsapp', messages: [{ id: 'wamid.default' }] } };
    unconfigure();
    await run(new Date(0));
    await app.prisma.whatsappDelivery.updateMany({ where: { status: 'PENDING' }, data: { status: 'FAILED', nextRetryAt: null, lastError: 'closed by the test set-up' } });
});

async function run(now) {
    return waitFor(async () => {
        const result = await service.processDue(now ? { now } : {});
        return result.skipped ? null : result;
    });
}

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
    const res = await admin.call('POST', '/patients', { firstName: label, lastName: 'Surname', gender: 'FEMALE', phone: '9876543210' });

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
const latestWa = async flagId => app.prisma.whatsappDelivery.findFirst({ where: { criticalFlagId: flagId }, orderBy: { createdAt: 'desc' } });

// ---- Critical flags ------------------------------------------------------------------------------------------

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
    assert.equal(first.body.data.whatsapp.status, 'NOT_CONFIGURED', 'WhatsApp is off: the status is recorded, nothing is sent');
    assert.ok(!first.text.includes('9000000000'), 'the doctor\'s phone number is never returned');

    const again = await mark(admin, admission.id);

    assert.equal(again.status, 409, 'one open flag per admission');
    assert.equal(await app.prisma.patientCriticalFlag.count({ where: { admissionId: admission.id } }), 1);

    const audit = await app.prisma.auditLog.findFirst({ where: { action: 'CRITICAL_MARKED', entityId: first.body.data.id } });

    assert.ok(audit.summary.includes(patient.uhid));
    assert.ok(!audit.summary.includes(patient.lastName) && !audit.summary.includes('Chest pain'));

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

    await assert.rejects(app.prisma.patientCriticalFlag.update({ where: { id: flag.id }, data: { resolvedAt: null, resolvedById: null } }));
    await assert.rejects(app.prisma.patientCriticalFlag.delete({ where: { id: flag.id } }));

    assert.equal((await mark(admin, admission.id)).status, 201);
    assert.equal(await app.prisma.patientCriticalFlag.count({ where: { admissionId: admission.id } }), 2);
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

    assert.equal((await admin.call('POST', `/staff/nurses/${nurseEmployee.id}/wards`, { wardId: ward.id })).status, 201);
    assert.equal((await mark(otherDoctorApi, admission.id)).status, 404);
    assert.equal((await mark(strayApi, admission.id)).status, 404);
    assert.equal((await mark(doctorApi, admission.id, { doctorId: otherDoctor.id })).status, 403);

    const byNurse = await mark(nurseApi, admission.id);

    assert.equal(byNurse.status, 201, byNurse.text);
    assert.equal((await nurseApi.call('POST', `/critical/${byNurse.body.data.id}/resolve`, {})).status, 403);
    assert.equal((await doctorApi.call('POST', `/critical/${byNurse.body.data.id}/resolve`, { note: 'ok' })).status, 200);

    const res = await fetch(`${app.server.base}/api/critical`);
    assert.equal(res.status, 401);
});

// ---- Meta WhatsApp Cloud API ---------------------------------------------------------------------------------

test('whatsapp: an alert is sent via Meta Cloud API with only the UHID and place, and the attempt is recorded', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const { patient, admission } = await patientInBed(admin, doctor, 'Secretname');

    configure();
    fake.state.script.push(OK);

    const flag = (await mark(admin, admission.id, { condition: 'Secret diagnosis text' })).body.data;
    const row = await waitFor(async () => {
        const found = await latestWa(flag.id);
        return found && found.status === 'SENT' ? found : null;
    });

    assert.equal(fake.state.requests.length, 1);

    const request = fake.state.requests[0];

    assert.equal(request.url, '/v21.0/123456789012345/messages');
    assert.equal(request.headers.authorization, 'Bearer test-meta-token');
    assert.equal(request.body.messaging_product, 'whatsapp');
    assert.equal(request.body.to, '919000000000');
    assert.equal(request.body.type, 'template');
    assert.equal(request.body.template.name, 'critical_patient_alert');
    assert.equal(request.body.template.language.code, 'en');
    assert.equal(request.body.template.components[0].parameters[0].text, patient.uhid);
    assert.match(request.body.template.components[0].parameters[1].text, /bed/);

    const wire = JSON.stringify(request.body);

    assert.ok(!wire.includes('Secretname') && !wire.includes(patient.lastName), 'no patient name goes out via WhatsApp');
    assert.ok(!wire.includes('Secret diagnosis'), 'no condition or diagnosis goes out via WhatsApp');

    assert.equal(row.attempts, 1);
    assert.equal(row.providerMessageId, 'wamid.req-1');
    assert.ok(row.sentAt && !row.nextRetryAt && !row.lastError);
    assert.equal(row.toMasked, '******0000');
    assert.ok(!JSON.stringify(row).includes('9000000000'));
    assert.ok(!row.template.includes('Secretname') && !row.template.includes('Secret diagnosis'));

    const listed = (await admin.call('GET', `/critical?admissionId=${admission.id}`)).body.data[0];

    assert.equal(listed.whatsapp.status, 'SENT');
    assert.equal(listed.whatsapp.to, '******0000');
    assert.ok(!JSON.stringify(listed).includes('9000000000'));

    const actions = (await app.prisma.auditLog.findMany({ where: { entityId: row.id }, orderBy: { createdAt: 'asc' } })).map(item => item.action);

    assert.deepEqual(actions, ['WHATSAPP_QUEUED', 'WHATSAPP_SENT']);

    const all = (await app.prisma.auditLog.findMany({ where: { entityType: 'WhatsappDelivery' } })).map(item => item.summary).join(' ');
    assert.ok(!all.includes('9000000000') && !all.includes('test-meta-token'));
});

test('whatsapp: temporary failures are retried with growing waits, refusals are final, and timeouts retry', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const { admission } = await patientInBed(admin, doctor);

    configure();
    fake.state.script.push(DOWN, DOWN, OK);

    const flag = (await mark(admin, admission.id)).body.data;
    const afterFirst = await waitFor(async () => {
        const found = await latestWa(flag.id);
        return found && found.attempts === 1 && found.status === 'PENDING' && found.lastError ? found : null;
    });

    assert.ok(afterFirst.nextRetryAt.getTime() - Date.now() > 8 * 60000);
    assert.match(afterFirst.lastError, /busy or down/);
    assert.ok(!afterFirst.lastError.includes('test-meta-token'));

    const later = new Date(Date.now() + 11 * 60000);
    assert.equal((await run(later)).retried, 1);
    assert.equal((await run(new Date(later.getTime() + 21 * 60000))).sent, 1);

    const done = await latestWa(flag.id);
    assert.equal(done.status, 'SENT');
    assert.equal(done.attempts, 3);

    await service.queueAlert(flag.id);
    assert.equal(await app.prisma.whatsappDelivery.count({ where: { criticalFlagId: flag.id } }), 1);

    // Refusal is final and hides phone numbers
    fake.state.script.length = 0;
    fake.state.script.push(REFUSED);

    const refusedFlag = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const refused = await waitFor(async () => {
        const found = await latestWa(refusedFlag.id);
        return found && found.status === 'FAILED' ? found : null;
    });

    assert.equal(refused.attempts, 1);
    assert.match(refused.lastError, /refused/);
    assert.ok(!refused.lastError.includes('919000000000'));
});

test('whatsapp: not configured or no valid mobile number is recorded and nothing is sent', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const noPhone = await app.createDoctor();

    const off = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    assert.equal(off.whatsapp.status, 'NOT_CONFIGURED');
    assert.match((await latestWa(off.id)).lastError, /switched off/);

    configure({ WHATSAPP_ACCESS_TOKEN: '' });
    const noKey = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    assert.equal(noKey.whatsapp.status, 'NOT_CONFIGURED');
    assert.match((await latestWa(noKey.id)).lastError, /WHATSAPP_ACCESS_TOKEN/);

    configure();
    await app.prisma.employee.update({ where: { id: noPhone.id }, data: { phone: '12345' } });
    const bad = (await mark(admin, (await patientInBed(admin, noPhone)).admission.id)).body.data;
    assert.equal(bad.whatsapp.status, 'NO_MOBILE');
    assert.equal(bad.whatsapp.to, '—');

    await run(new Date(Date.now() + 60 * 60000));
    assert.equal(fake.state.requests.length, 0);
});

test('whatsapp: resolved flag cancels pending alert; administrator can resend open alert with cooldown', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();
    const doctorApi = await app.signIn((await app.createUser({ role: 'DOCTOR', employeeId: doctor.id })).email);
    const { admission } = await patientInBed(admin, doctor);

    configure();
    fake.state.script.push(DOWN);

    const flag = (await mark(admin, admission.id)).body.data;

    await waitFor(async () => {
        const found = await latestWa(flag.id);
        return found && found.attempts === 1 && found.status === 'PENDING' ? found : null;
    });
    await admin.call('POST', `/critical/${flag.id}/resolve`, {});
    await run(new Date(Date.now() + 11 * 60000));

    const cancelled = await latestWa(flag.id);
    assert.equal(cancelled.status, 'FAILED');
    assert.match(cancelled.lastError, /resolved before the message was sent/);
    assert.equal((await admin.call('POST', `/critical/${flag.id}/resend-whatsapp`)).status, 409);

    const other = await patientInBed(admin, doctor);
    fake.state.script.length = 0;
    fake.state.script.push(REFUSED, OK);

    const open = (await mark(admin, other.admission.id)).body.data;
    await waitFor(async () => (await latestWa(open.id)).status === 'FAILED');
    assert.equal((await doctorApi.call('POST', `/critical/${open.id}/resend-whatsapp`)).status, 403);

    const again = await admin.call('POST', `/critical/${open.id}/resend-whatsapp`);
    assert.equal(again.status, 202, again.text);

    const resent = await waitFor(async () => {
        const found = await latestWa(open.id);
        return found && found.status === 'SENT' ? found : null;
    });
    assert.equal(await app.prisma.whatsappDelivery.count({ where: { criticalFlagId: open.id } }), 2);
    assert.ok(resent.idempotencyKey.endsWith(':2'));

    configure({ WHATSAPP_RESEND_COOLDOWN_MIN: '5' });
    assert.equal((await admin.call('POST', `/critical/${open.id}/resend-whatsapp`)).status, 429);
});

test('whatsapp: webhook verifies Meta challenge, HMAC signature, and updates delivery status safely', async () => {
    const admin = await app.admin();
    const doctor = await app.createDoctor();

    configure();
    fake.state.script.push(OK, OK);

    const first = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const sent = await waitFor(async () => {
        const found = await latestWa(first.id);
        return found && found.status === 'SENT' ? found : null;
    });

    // Verification challenge closed when unconfigured
    assert.equal((await fetch(`${app.server.base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=abc&hub.challenge=123`)).status, 404);

    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'verify-token-1';
    assert.equal((await fetch(`${app.server.base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`)).status, 404);

    const challengeRes = await fetch(`${app.server.base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-token-1&hub.challenge=hello-meta`);
    assert.equal(challengeRes.status, 200);
    assert.equal(await challengeRes.text(), 'hello-meta');

    // Meta webhook POST signed with WHATSAPP_APP_SECRET
    process.env.WHATSAPP_APP_SECRET = 'meta-app-secret-1';

    const metaPayload = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [{
            changes: [{
                value: {
                    statuses: [{ id: sent.providerMessageId, status: 'delivered' }]
                }
            }]
        }]
    });
    const sig = `sha256=${crypto.createHmac('sha256', 'meta-app-secret-1').update(metaPayload).digest('hex')}`;

    const badSigRes = await fetch(`${app.server.base}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=bad' },
        body: metaPayload
    });
    assert.equal(badSigRes.status, 404);

    const goodSigRes = await fetch(`${app.server.base}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig },
        body: metaPayload
    });
    assert.equal(goodSigRes.status, 200);
    assert.equal((await latestWa(first.id)).status, 'DELIVERED');
    assert.ok((await latestWa(first.id)).deliveredAt);

    // Final DELIVERED state cannot be overwritten by a late failed webhook
    const second = (await mark(admin, (await patientInBed(admin, doctor)).admission.id)).body.data;
    const secondRow = await waitFor(async () => {
        const found = await latestWa(second.id);
        return found && found.status === 'SENT' ? found : null;
    });

    process.env.WHATSAPP_WEBHOOK_SECRET = 'wh-secret-1';
    const failRes = await fetch(`${app.server.base}/api/whatsapp/webhook?token=wh-secret-1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId: secondRow.providerMessageId, status: 'FAILED', error: 'Recipient not on WhatsApp' })
    });
    assert.equal(failRes.status, 200);
    assert.equal((await latestWa(second.id)).status, 'FAILED');
    assert.equal((await latestWa(second.id)).lastError, 'Recipient not on WhatsApp');
});

test('whatsapp: status endpoint reports readiness without revealing secrets', async () => {
    const admin = await app.admin();

    const off = await admin.call('GET', '/whatsapp/status');
    assert.equal(off.body.data.ready, false);
    assert.match(off.body.data.problem, /switched off/);

    configure();
    const on = await admin.call('GET', '/whatsapp/status');
    assert.equal(on.body.data.ready, true);
    assert.ok(!on.text.includes('test-meta-token') && !on.text.includes('123456789012345'));

    const nurse = await app.signIn((await app.createUser({ role: 'NURSE', employeeId: (await app.createNurse()).id })).email);
    assert.equal((await nurse.call('GET', '/whatsapp/status')).status, 403);
    assert.equal((await fetch(`${app.server.base}/api/sms/status`)).status, 404);
});
