const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ZodError } = require('zod');

const LOG_FILE = path.join(__dirname, '..', '..', 'logs', 'server-errors.log');

// Keeps a short record of every unexpected error (no request body, no secrets) so a
// generic 'Internal server error' can be traced. Best effort: never throws.
function logServerError(reference, req, err) {
    try {
        const first = String((err && err.message) || err).split('\n').map(line => line.trim()).filter(Boolean).slice(-3).join(' | ');
        const stack = String((err && err.stack) || '').split('\n').slice(0, 6).join('\n   ');
        const line = `${new Date().toISOString()} ref=${reference} ${req.method} ${(req.originalUrl || req.url).split('?')[0]} ${(err && (err.code || err.name)) || 'Error'}: ${first}\n   ${stack}\n`;

        fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
        fs.appendFileSync(LOG_FILE, line);
    } catch {
        // logging must never break the response
    }
}

// A friendlier answer for the "only one current ..." unique indexes. Prisma names the model and the fields of the
// refused index; any other duplicate gets the general message.
const DUPLICATE_RULES = [
    { model: 'Admission', fields: ['patientId'], message: 'This patient already has an open admission.' },
    { model: 'BedAllocation', fields: ['bedId'], message: 'That bed is already in use.' },
    { model: 'BedAllocation', fields: ['admissionId'], message: 'This admission already has a current bed.' },
    { model: 'PatientDoctorAssignment', fields: ['admissionId'], message: 'This admission already has a current doctor assignment.' },
    { model: 'NurseWardAssignment', fields: ['nurseId'], message: 'This nurse already has an open ward assignment. End it before assigning another ward.' },
    { model: 'Appointment', fields: ['doctorId', 'scheduledStart'], message: 'Doctor already has an appointment during this time.' }
];

function duplicateMessage(meta) {
    const model = meta && meta.modelName;
    const target = [].concat((meta && meta.target) || []).map(String);
    const rule = DUPLICATE_RULES.find(item => item.model === model && item.fields.length === target.length && item.fields.every(field => target.includes(field)));

    return rule ? rule.message : 'A record with these details already exists.';
}

// The messages SQLite gives for a refused raw statement (the integrity migration writes the trigger texts).
function rawRefusal(text) {
    const message = String(text || '');

    if (/UNIQUE constraint failed/i.test(message)) return { status: 409, message: 'A record with these details already exists.', code: 'DUPLICATE_RECORD' };
    if (/FOREIGN KEY constraint failed/i.test(message)) return { status: 409, message: 'A related record does not exist or is still in use.', code: 'RELATED_RECORD' };
    if (/cannot be deleted|append-only/i.test(message)) return { status: 409, message: 'This record is protected: it cannot be deleted or edited that way. Archive it or change its status instead.', code: 'PROTECTED_RECORD' };
    if (/CHECK constraint failed|Employee is not a/i.test(message)) return { status: 409, message: 'The database refused these values because they break a data rule.', code: 'DATA_RULE' };

    return null;
}

// Convert any thrown error into { status, message, code?, errors? }.
function mapError(err) {
    if (err instanceof ZodError) {
        return {
            status: 400,
            message: 'Validation failed.',
            errors: err.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        };
    }

    // Prisma known request errors (matched by name to avoid loading the client)
    if (err && err.name === 'PrismaClientKnownRequestError') {
        switch (err.code) {
            case 'P2002':
                return {
                    status: 409,
                    message: duplicateMessage(err.meta),
                    code: 'DUPLICATE_RECORD'
                };
            case 'P2025':
                return { status: 404, message: 'Record not found.' };
            case 'P2003':
                // SQLite reports a trigger refusal (a protected record, an append-only log) as P2003 too, so the
                // message covers both: a missing or still-used related record, or a protected record.
                return {
                    status: 409,
                    message: 'A related record does not exist or is still in use, or this record is protected and cannot be deleted (archive it or change its status instead).',
                    code: 'RELATED_RECORD'
                };
            case 'P2034':
                return {
                    status: 409,
                    message: 'The request conflicted with another change. Please retry.',
                    code: 'WRITE_CONFLICT'
                };
            case 'P2010': {
                // A raw statement refused by the database. The rule that refused it is named in the message.
                const refusal = rawRefusal(err.meta && err.meta.message);

                return refusal || { status: 500, message: 'Internal server error.' };
            }
            case 'P1008':
            case 'P2024':
                // The single SQLite connection or the file stayed busy for too long.
                return { status: 503, message: 'The database is busy. Please try again in a moment.', code: 'DATABASE_BUSY', expected: true };
            default:
                return { status: 500, message: 'Internal server error.' };
        }
    }

    // body-parser errors
    if (err && err.type === 'entity.parse.failed') {
        return { status: 400, message: 'Request body is not valid JSON.' };
    }

    if (err && err.type === 'entity.too.large') {
        return { status: 413, message: 'Request body is too large.' };
    }

    const status = Number(err && err.status);

    // An HttpError is a deliberate answer with a message written to be shown, so a
    // 503 ("this feature is not configured") is reported as such, not as a crash.
    if (err && err.name === 'HttpError' && status >= 500 && status < 600) {
        const mapped = { status, message: err.message, expected: true };

        if (err.code && typeof err.code === 'string') mapped.code = err.code;
        if (err.details) mapped.errors = err.details;

        return mapped;
    }

    if (status >= 400 && status < 500) {
        const mapped = { status, message: err.message };

        if (err.code && typeof err.code === 'string') mapped.code = err.code;

        // Details from validation helpers (zod flatten output)
        if (err.details) mapped.errors = err.details;

        return mapped;
    }

    return { status: 500, message: 'Internal server error.' };
}

function notFoundHandler(req, res) {
    res.status(404).json({
        success: false,
        message: 'API endpoint not found.',
        // Helps tell a typo apart from a backend that was started before this route existed.
        endpoint: `${req.method} ${(req.originalUrl || req.url).split('?')[0]}`
    });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);

    const mapped = mapError(err);

    const body = { success: false, message: mapped.message };

    if (mapped.status >= 500 && !mapped.expected) {
        body.reference = crypto.randomBytes(4).toString('hex');
        console.error(
            `Server error [${body.reference}] on ${req.method} ${req.path}:`,
            err && err.stack ? err.stack : err
        );
        logServerError(body.reference, req, err);
    }

    if (mapped.code) body.code = mapped.code;
    if (mapped.errors) body.errors = mapped.errors;

    return res.status(mapped.status).json(body);
}

module.exports = { mapError, notFoundHandler, errorHandler };
