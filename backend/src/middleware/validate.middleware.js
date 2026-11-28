const { z } = require('zod');
const { HttpError } = require('../utils/http-error');

const uuidSchema = z.string().uuid();

// Use with router.param('id', validateUuidParam) so a malformed id returns 400
// instead of reaching the database.
function validateUuidParam(req, res, next, value) {
    if (!uuidSchema.safeParse(value).success) {
        return next(new HttpError(400, 'Invalid identifier.'));
    }

    next();
}

// Parse and replace req.query with validated values.
function validateQuery(schema) {
    return (req, res, next) => {
        const result = schema.safeParse(req.query);

        if (!result.success) {
            return next(result.error);
        }

        req.validatedQuery = result.data;
        next();
    };
}

module.exports = { validateUuidParam, validateQuery };
