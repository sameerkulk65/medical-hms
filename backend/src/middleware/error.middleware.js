const { ZodError } = require('zod');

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
                    message: 'A record with these details already exists.',
                    code: 'DUPLICATE_RECORD'
                };
            case 'P2025':
                return { status: 404, message: 'Record not found.' };
            case 'P2003':
                return {
                    status: 409,
                    message: 'A related record does not exist or is still in use.',
                    code: 'RELATED_RECORD'
                };
            case 'P2034':
                return {
                    status: 409,
                    message: 'The request conflicted with another change. Please retry.',
                    code: 'WRITE_CONFLICT'
                };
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

    if (mapped.status >= 500) {
        console.error(
            `Server error on ${req.method} ${req.path}:`,
            err && err.stack ? err.stack : err
        );
    }

    const body = { success: false, message: mapped.message };

    if (mapped.code) body.code = mapped.code;
    if (mapped.errors) body.errors = mapped.errors;

    return res.status(mapped.status).json(body);
}

module.exports = { mapError, notFoundHandler, errorHandler };
