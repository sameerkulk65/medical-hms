const crypto = require('crypto');

// Human-readable unique reference such as INV-20261128-9F3A1C.
// Collisions are caught by the unique index on the column; callers retry.
function newNumber(prefix) {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();

    return `${prefix}-${day}-${suffix}`;
}

module.exports = { newNumber };
