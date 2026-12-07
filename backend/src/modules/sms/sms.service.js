// SMS alerts to the doctor assigned to a critical patient.
//
// Privacy: the message holds only the patient's UHID and the ward / bed, and tells the doctor to open the
// application. No name, no diagnosis and no condition ever leave the hospital by SMS. The doctor's full number is
// read from the employee record when a message is sent and is never stored in sms_deliveries (a masked form is).
//
// Flow: marking a patient critical queues a row (PENDING, or NOT_CONFIGURED / NO_MOBILE when it cannot be sent).
// A background worker sends due rows, records every attempt, retries temporary failures with growing waits and
// stops at the attempt limit (FAILED). Every step is audited; nothing is deleted.
const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { readConfig, configProblem } = require('./sms.config');
const msg91 = require('./providers/msg91');

const DAY_MS = 86400000;

// Digits with the country code, or null when the number cannot be a mobile number.
function normalizeNumber(raw, countryCode) {
    const text = String(raw || '').trim();
    let digits = text.replace(/\D/g, '');

    if (!digits) return null;
    if (text.startsWith('+')) return digits.length >= 11 && digits.length <= 15 ? digits : null;

    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10) return `${countryCode}${digits}`;
    if (digits.length === 12 && digits.startsWith(countryCode)) return digits;

    return null;
}

const mask = number => (number ? `******${number.slice(-4)}` : '—');

// Template variables: letters, digits, spaces and a few separators only (DLT templates restrict variable content).
const cleanVar = (value, max) => String(value || '').replace(/[^A-Za-z0-9 \-/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const flagForSms = {
    id: true,
    resolvedAt: true,
    assignedDoctorId: true,
    patient: { select: { uhid: true } },
    assignedDoctor: { select: { employee: { select: { phone: true } } } },
    admission: { select: { bedAllocations: { where: { toAt: null }, take: 1, select: { bed: { select: { bedNumber: true, ward: { select: { name: true } } } } } } } }
};

function variablesFor(flag) {
    const allocation = flag.admission.bedAllocations[0];
    const place = allocation ? `${allocation.bed.ward.name} bed ${allocation.bed.bedNumber}` : 'ward';

    return { var1: cleanVar(flag.patient.uhid, 30), var2: cleanVar(place, 30) };
}

// The text as the DLT template will show it, kept for the record (it contains no name and no condition).
const renderText = vars => `Medicare HMS ALERT: Patient ${vars.var1} (${vars.var2}) needs urgent attention. Open Medicare HMS to see details.`;

function audit(action, row, summary, req) {
    return recordAudit({ req, action, entityType: 'SmsDelivery', entityId: row.id, summary });
}

async function createDelivery(flag, sequence, req) {
    const config = readConfig();
    const vars = variablesFor(flag);
    const number = normalizeNumber(flag.assignedDoctor.employee.phone, config.countryCode);
    const problem = configProblem(config);
    let status = 'PENDING';
    let lastError = null;

    if (!number) {
        status = 'NO_MOBILE';
        lastError = flag.assignedDoctor.employee.phone ? 'The doctor\'s mobile number is not a valid mobile number.' : 'The doctor has no mobile number on record.';
    } else if (problem) {
        status = 'NOT_CONFIGURED';
        lastError = problem;
    }

    try {
        const row = await prisma.smsDelivery.create({
            data: {
                criticalFlagId: flag.id,
                doctorId: flag.assignedDoctorId,
                toMasked: mask(number),
                template: renderText(vars),
                status,
                lastError,
                nextRetryAt: status === 'PENDING' ? new Date() : null,
                idempotencyKey: `critical:${flag.id}:${flag.assignedDoctorId}:${sequence}`
            }
        });

        audit('SMS_QUEUED', row, status === 'PENDING' ? 'SMS alert queued' : `SMS alert recorded as ${status}`, req);

        // try at once rather than waiting for the next worker tick
        if (status === 'PENDING') setImmediate(() => processDue().catch(error => console.error('[sms] worker error:', error.message)));

        return row;
    } catch (error) {
        // the same alert queued twice (a double click): the key is unique, so the second one is simply the first
        if (error && (error.code === 'P2002' || /UNIQUE constraint failed/i.test(String(error.message)))) {
            return prisma.smsDelivery.findUnique({ where: { idempotencyKey: `critical:${flag.id}:${flag.assignedDoctorId}:${sequence}` } });
        }

        throw error;
    }
}

// Called when a patient is marked critical.
async function queueAlert(flagId, req) {
    const flag = await prisma.patientCriticalFlag.findUnique({ where: { id: flagId }, select: flagForSms });

    if (!flag) return null;

    return createDelivery(flag, 1, req);
}

// An administrator sends another alert for a flag that is still open (after a failure, or a wrong number was fixed).
async function resend(user, flagId, req) {
    const flag = await prisma.patientCriticalFlag.findUnique({ where: { id: flagId }, select: flagForSms });

    if (!flag) throw new HttpError(404, 'Critical flag not found.');
    if (flag.resolvedAt) throw new HttpError(409, 'This flag is resolved, so no alert is sent.');

    const { resendCooldownMinutes } = readConfig();
    const previous = await prisma.smsDelivery.findMany({ where: { criticalFlagId: flagId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });

    if (previous.length && Date.now() - previous[0].createdAt.getTime() < resendCooldownMinutes * 60000) {
        throw new HttpError(429, `An alert was queued a moment ago. Wait ${resendCooldownMinutes} minute${resendCooldownMinutes === 1 ? '' : 's'} before sending another.`);
    }

    const row = await createDelivery(flag, previous.length + 1, req);

    recordAudit({ req, action: 'SMS_RESEND', entityType: 'SmsDelivery', entityId: row.id, summary: 'SMS alert sent again by an administrator' });

    return row;
}

let running = false;

// Sends every due message. Safe to call at any time and from several places: one run at a time, and each message is
// claimed (its attempt counted) before it is sent, so nothing is sent twice.
async function processDue({ now = new Date(), fetchImpl } = {}) {
    if (running) return { sent: 0, retried: 0, failed: 0, skipped: true };

    running = true;

    const outcome = { sent: 0, retried: 0, failed: 0, skipped: false };

    try {
        const config = readConfig();
        const problem = configProblem(config);

        // Not configured: leave the rows alone. They go out once SMS is switched on and the server restarted,
        // or an administrator resends.
        if (problem) return outcome;

        const due = await prisma.smsDelivery.findMany({ where: { status: 'PENDING', nextRetryAt: { lte: now } }, orderBy: { nextRetryAt: 'asc' }, take: 20 });

        for (const row of due) {
            const claimed = await prisma.smsDelivery.updateMany({
                where: { id: row.id, status: 'PENDING', attempts: row.attempts },
                data: { attempts: { increment: 1 }, nextRetryAt: new Date(now.getTime() + config.timeoutMs * 2 + 5000) }
            });

            if (claimed.count === 0) continue;

            const attempt = row.attempts + 1;
            const flag = await prisma.patientCriticalFlag.findUnique({ where: { id: row.criticalFlagId }, select: flagForSms });
            const number = flag ? normalizeNumber(flag.assignedDoctor.employee.phone, config.countryCode) : null;

            // the flag was resolved while the message waited: no need to alert anyone any more
            if (!flag || flag.resolvedAt) {
                await prisma.smsDelivery.update({ where: { id: row.id }, data: { status: 'FAILED', nextRetryAt: null, lastError: 'Cancelled: the critical flag was resolved before the message was sent.' } });
                outcome.failed += 1;
                continue;
            }

            if (!number) {
                await prisma.smsDelivery.update({ where: { id: row.id }, data: { status: 'NO_MOBILE', nextRetryAt: null, lastError: 'The doctor has no valid mobile number on record.' } });
                audit('SMS_FAILED', row, 'SMS not sent: no valid mobile number', undefined);
                outcome.failed += 1;
                continue;
            }

            try {
                const result = await msg91.send(config, { number, vars: variablesFor(flag) }, fetchImpl);

                await prisma.smsDelivery.update({ where: { id: row.id }, data: { status: 'SENT', sentAt: new Date(), nextRetryAt: null, lastError: null, providerMessageId: result.providerMessageId } });
                audit('SMS_SENT', row, `SMS alert sent to the provider (attempt ${attempt})`, undefined);
                outcome.sent += 1;
            } catch (error) {
                const retryable = Boolean(error && error.retryable);
                const exhausted = attempt >= config.maxAttempts;
                const message = String(error && error.message ? error.message : 'Unknown error').slice(0, 200);

                if (retryable && !exhausted) {
                    const wait = config.retryMinutes[Math.min(attempt - 1, config.retryMinutes.length - 1)];

                    await prisma.smsDelivery.update({ where: { id: row.id }, data: { status: 'PENDING', nextRetryAt: new Date(now.getTime() + wait * 60000), lastError: message } });
                    audit('SMS_RETRY', row, `SMS attempt ${attempt} failed; next try in ${wait} minute${wait === 1 ? '' : 's'}`, undefined);
                    outcome.retried += 1;
                } else {
                    await prisma.smsDelivery.update({ where: { id: row.id }, data: { status: 'FAILED', nextRetryAt: null, lastError: message } });
                    audit('SMS_FAILED', row, `SMS failed after ${attempt} attempt${attempt === 1 ? '' : 's'}`, undefined);
                    outcome.failed += 1;
                }
            }
        }
    } finally {
        running = false;
    }

    return outcome;
}

// A delivery report from the provider (see sms.routes.js): the message reached the phone, or it did not.
async function recordDeliveryReport({ requestId, status, error }) {
    const row = await prisma.smsDelivery.findFirst({ where: { providerMessageId: String(requestId || '') } });

    if (!row) return null;

    // only a message that was handed to the provider can still change; a final state is never overwritten
    if (row.status !== 'SENT') return row;

    const data = status === 'DELIVERED' ? { status: 'DELIVERED', deliveredAt: new Date() } : { status: 'FAILED', lastError: String(error || 'The provider could not deliver the message.').slice(0, 200) };
    const updated = await prisma.smsDelivery.update({ where: { id: row.id }, data });

    audit(status === 'DELIVERED' ? 'SMS_DELIVERED' : 'SMS_FAILED', row, status === 'DELIVERED' ? 'SMS delivered to the phone' : 'SMS could not be delivered (provider report)', undefined);

    return updated;
}

let timer = null;

// Starts the background worker (server.js). unref(): it never keeps the process alive on its own.
function startWorker(intervalMs = 30000) {
    if (timer) return;

    timer = setInterval(() => processDue().catch(error => console.error('[sms] worker error:', error.message)), intervalMs);
    timer.unref();
    processDue().catch(error => console.error('[sms] worker error:', error.message));
}

function stopWorker() {
    if (timer) clearInterval(timer);
    timer = null;
}

module.exports = { queueAlert, resend, processDue, recordDeliveryReport, startWorker, stopWorker, normalizeNumber, mask, renderText, DAY_MS };
