const { z } = require('zod');
const { HttpError } = require('./http-error');

// Parses request data with a Zod schema and throws a 400 HttpError on failure.
function parse(schema, data) {
    const result = schema.safeParse(data);

    if (!result.success) {
        throw new HttpError(400, 'Validation failed.', {
            details: result.error.flatten()
        });
    }

    return result.data;
}

const paging = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25)
});

// Money with at most two decimals, never negative.
const money = z.coerce
    .number()
    .finite()
    .min(0)
    .max(99999999)
    .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'At most two decimal places');

const toCents = value => Math.round(Number(value) * 100);
const fromCents = cents => Number((cents / 100).toFixed(2));

function pageMeta(total, { page, limit }) {
    return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) };
}

module.exports = { parse, paging, money, toCents, fromCents, pageMeta };
