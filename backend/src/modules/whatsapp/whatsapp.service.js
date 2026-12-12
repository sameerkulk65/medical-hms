// WhatsApp alerts (Meta WhatsApp Cloud API) to the doctor assigned to a critical patient.
//
// Privacy: the message holds only the patient's UHID and the ward / bed, and tells the doctor to open the
// application. No name, no diagnosis and no condition ever leave the hospital via WhatsApp. The doctor's full number
// is read from the employee record when a message is sent and is never stored in whatsapp_deliveries (only masked).
//
// Flow: marking a patient critical queues a row (PENDING, or NOT_CONFIGURED / NO_MOBILE when it cannot be sent).
// A background worker sends due rows, records every attempt, retries temporary failures with growing waits and
// stops at the attempt limit (FAILED). Every step is audited; nothing is deleted.
const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { readConfig, configProblem } = require('./whatsapp.config');
const metaProvider = require('./providers/meta');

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

// Template variables: letters, digits, spaces and a few separators only.
const cleanVar = (value, max) => String(value || '').replace(/[^A-Za-z0-9 \-/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const flagForWhatsapp = {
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

// Privacy-safe summary of the template message kept for the record (no patient name or condition).
const renderText = vars => `Medicare HMS ALERT: Patient ${vars.var1} (${vars.var2}) needs urgent attention. Open Medicare HMS to see details.`;

function audit(action, row, summary, req) {
    return recordAudit({ req, action, entityType: 'WhatsappDelivery', entityId: row.id, summary });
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

    const idempotencyKey = `critical:wa:${flag.id}:${flag.assignedDoctorId}:${sequence}`;

    try {
        const row = await prisma.whatsappDelivery.create({
            data: {
                criticalFlagId: flag.id,
                doctorId: flag.assignedDoctorId,
                toMasked: mask(number),
                template: renderText(vars),
                status,
                lastError,
                nextRetryAt: status === 'PENDING' ? new Date() : null,
                idempotencyKey
            }
        });

        audit('WHATSAPP_QUEUED', row, status === 'PENDING' ? 'WhatsApp alert queued' : `WhatsApp alert recorded as ${status}`, req);

        if (status === 'PENDING') {
            setImmediate(() => processDue().catch(error => console.error('[whatsapp] worker error:', error.message)));
        }

        return row;
    } catch (error) {
        if (error && (error.code === 'P2002' || /UNIQUE constraint failed/i.test(String(error.message)))) {
            return prisma.whatsappDelivery.findUnique({ where: { idempotencyKey } });
        }

        throw error;
    }
}

// Called when a patient is marked critical.
async function queueAlert(flagId, req) {
    const flag = await prisma.patientCriticalFlag.findUnique({ where: { id: flagId }, select: flagForWhatsapp });

    if (!flag) return null;

    return createDelivery(flag, 1, req);
}

// An administrator sends another WhatsApp alert for a flag that is still open.
async function resend(user, flagId, req) {
    const flag = await prisma.patientCriticalFlag.findUnique({ where: { id: flagId }, select: flagForWhatsapp });

    if (!flag) throw new HttpError(404, 'Critical flag not found.');
    if (flag.resolvedAt) throw new HttpError(409, 'This flag is already resolved, so no alert was sent.');

    const { resendCooldownMinutes } = readConfig();
    const previous = await prisma.whatsappDelivery.findMany({ where: { criticalFlagId: flagId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });

    if (previous.length && Date.now() - previous[0].createdAt.getTime() < resendCooldownMinutes * 60000) {
        throw new HttpError(429, `An alert was queued a moment ago. Wait ${resendCooldownMinutes} minute${resendCooldownMinutes === 1 ? '' : 's'} before sending another.`);
    }

    const row = await createDelivery(flag, previous.length + 1, req);

    recordAudit({ req, action: 'WHATSAPP_RESEND', entityType: 'WhatsappDelivery', entityId: row.id, summary: 'WhatsApp alert sent again by an administrator' });

    return row;
}

let running = false;

async function processDue({ now = new Date(), fetchImpl } = {}) {
    if (running) return { sent: 0, retried: 0, failed: 0, skipped: true };

    running = true;

    const outcome = { sent: 0, retried: 0, failed: 0, skipped: false };

    try {
        const config = readConfig();
        const problem = configProblem(config);

        if (problem) return outcome;

        const due = await prisma.whatsappDelivery.findMany({ where: { status: 'PENDING', nextRetryAt: { lte: now } }, orderBy: { nextRetryAt: 'asc' }, take: 20 });

        for (const row of due) {
            const claimed = await prisma.whatsappDelivery.updateMany({
                where: { id: row.id, status: 'PENDING', attempts: row.attempts },
                data: { attempts: { increment: 1 }, nextRetryAt: new Date(now.getTime() + config.timeoutMs * 2 + 5000) }
            });

            if (claimed.count === 0) continue;

            const attempt = row.attempts + 1;
            const flag = await prisma.patientCriticalFlag.findUnique({ where: { id: row.criticalFlagId }, select: flagForWhatsapp });
            const number = flag ? normalizeNumber(flag.assignedDoctor.employee.phone, config.countryCode) : null;

            if (!flag || flag.resolvedAt) {
                await prisma.whatsappDelivery.update({ where: { id: row.id }, data: { status: 'FAILED', nextRetryAt: null, lastError: 'Cancelled: the critical flag was resolved before the message was sent.' } });
                outcome.failed += 1;
                continue;
            }

            if (!number) {
                await prisma.whatsappDelivery.update({ where: { id: row.id }, data: { status: 'NO_MOBILE', nextRetryAt: null, lastError: 'The doctor has no valid mobile number on record.' } });
                audit('WHATSAPP_FAILED', row, 'WhatsApp not sent: no valid mobile number', undefined);
                outcome.failed += 1;
                continue;
            }

            try {
                const result = await metaProvider.send(config, { number, vars: variablesFor(flag) }, fetchImpl);

                await prisma.whatsappDelivery.update({ where: { id: row.id }, data: { status: 'SENT', sentAt: new Date(), nextRetryAt: null, lastError: null, providerMessageId: result.providerMessageId } });
                audit('WHATSAPP_SENT', row, `WhatsApp alert sent via Meta Cloud API (attempt ${attempt})`, undefined);
                outcome.sent += 1;
            } catch (error) {
                const retryable = Boolean(error && error.retryable);
                const exhausted = attempt >= config.maxAttempts;
                const message = String(error && error.message ? error.message : 'Unknown error').slice(0, 200);

                if (retryable && !exhausted) {
                    const wait = config.retryMinutes[Math.min(attempt - 1, config.retryMinutes.length - 1)];

                    await prisma.whatsappDelivery.update({ where: { id: row.id }, data: { status: 'PENDING', nextRetryAt: new Date(now.getTime() + wait * 60000), lastError: message } });
                    audit('WHATSAPP_RETRY', row, `WhatsApp attempt ${attempt} failed; next try in ${wait} minute${wait === 1 ? '' : 's'}`, undefined);
                    outcome.retried += 1;
                } else {
                    await prisma.whatsappDelivery.update({ where: { id: row.id }, data: { status: 'FAILED', nextRetryAt: null, lastError: message } });
                    audit('WHATSAPP_FAILED', row, `WhatsApp failed after ${attempt} attempt${attempt === 1 ? '' : 's'}`, undefined);
                    outcome.failed += 1;
                }
            }
        }
    } finally {
        running = false;
    }

    return outcome;
}

// Records a delivery status update from Meta WhatsApp Cloud API webhook or normalized delivery report.
async function recordDeliveryReport({ messageId, requestId, status, error }) {
    const providerId = String(messageId || requestId || '');
    const row = await prisma.whatsappDelivery.findFirst({ where: { providerMessageId: providerId } });

    if (!row) return null;

    // Only a message handed to WhatsApp Cloud API can still transition; final states are immutable.
    if (row.status !== 'SENT') return row;

    const data = status === 'DELIVERED'
        ? { status: 'DELIVERED', deliveredAt: new Date() }
        : { status: 'FAILED', lastError: String(error || 'WhatsApp could not deliver the message.').slice(0, 200) };
    const updated = await prisma.whatsappDelivery.update({ where: { id: row.id }, data });

    audit(
        status === 'DELIVERED' ? 'WHATSAPP_DELIVERED' : 'WHATSAPP_FAILED',
        row,
        status === 'DELIVERED' ? 'WhatsApp alert delivered to the doctor' : 'WhatsApp alert could not be delivered (webhook report)',
        undefined
    );

    return updated;
}

// Parses Meta WhatsApp Cloud API webhook status events.
async function processMetaWebhook(payload) {
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    let updated = 0;

    for (const entry of entries) {
        const changes = Array.isArray(entry?.changes) ? entry.changes : [];

        for (const change of changes) {
            const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];

            for (const item of statuses) {
                const rawStatus = String(item?.status || '').toLowerCase();

                if (rawStatus === 'delivered' || rawStatus === 'read') {
                    const res = await recordDeliveryReport({ messageId: item.id, status: 'DELIVERED' });

                    if (res) updated += 1;
                } else if (rawStatus === 'failed') {
                    const errObj = Array.isArray(item.errors) ? item.errors[0] : null;
                    const errText = errObj ? (errObj.message || errObj.title || errObj.details) : undefined;
                    const res = await recordDeliveryReport({ messageId: item.id, status: 'FAILED', error: errText });

                    if (res) updated += 1;
                }
            }
        }
    }

    return updated;
}

let timer = null;

function startWorker(intervalMs = 30000) {
    if (timer) return;

    timer = setInterval(() => processDue().catch(error => console.error('[whatsapp] worker error:', error.message)), intervalMs);
    timer.unref();
    processDue().catch(error => console.error('[whatsapp] worker error:', error.message));
}

function stopWorker() {
    if (timer) clearInterval(timer);
    timer = null;
}

module.exports = {
    queueAlert,
    resend,
    processDue,
    recordDeliveryReport,
    processMetaWebhook,
    startWorker,
    stopWorker,
    normalizeNumber,
    mask,
    renderText,
    DAY_MS
};
