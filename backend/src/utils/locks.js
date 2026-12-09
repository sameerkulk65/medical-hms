// Serialising work on one record inside a transaction.
//
// PostgreSQL had row locks (SELECT ... FOR UPDATE). SQLite has none: it allows ONE writer at a time for the whole
// database file. The equivalent is to write first. A no-op UPDATE of the row takes SQLite's write lock at once,
// so any other writer waits (up to the busy timeout) until this transaction commits or rolls back, and the checks
// that follow (is the bed free? is the slot taken? what is the balance?) cannot be raced.
//
// Inside this application the connection pool already holds a single connection (see config/sqlite.js), so
// transactions of the application itself run one after another. The lock still matters: it protects against OTHER
// processes that use the same file (a seed script, a backup tool, a second server), and it keeps the code correct
// if the pool is ever widened. The partial unique indexes remain the last line of defence either way.
//
// Take it as early as possible in an interactive transaction. A transaction that reads first and writes later can,
// when another process wrote in between, be refused by SQLite with "database is locked".
//
// The table and column names are written in the code, never taken from a request; they are still checked.

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

async function lockRow(tx, table, id, column = 'id') {
    if (!IDENTIFIER.test(table) || !IDENTIFIER.test(column)) throw new Error('Invalid lock target.');

    await tx.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = "${column}" WHERE "${column}" = ?`, id);
}

module.exports = { lockRow };
