const crypto = require('crypto');
const path = require('path');

// Helpers for the SQLite database URL. Pure functions (no Prisma, no file access), so they are easy to test.
//
// DATABASE_URL looks like   file:C:/ProgramData/MedicareHMS/dev.db   (forward slashes work on Windows)
// A relative path (file:./dev.db) is resolved against the folder that holds schema.prisma, which is what the
// Prisma command line does, so the application and "prisma migrate deploy" always use the same file.

const SCHEMA_DIR = path.resolve(__dirname, '..', '..', 'prisma');

// Folders whose sync clients can lock or corrupt a database file that is open.
const SYNCED_FOLDER = /(^|[\\/])(onedrive[^\\/]*|dropbox|google ?drive|icloud ?drive|box sync)([\\/]|$)/i;

// (a value copied into .env with quotes around it is still a SQLite address)
const isSqliteUrl = raw => typeof raw === 'string' && /^["']?file:/i.test(raw.trim());

function splitUrl(raw) {
    const value = String(raw || '').trim().replace(/^["']|["']$/g, '');
    const withoutScheme = value.replace(/^file:/i, '');
    const [pathPart, query = ''] = withoutScheme.split('?');

    return { pathPart, params: new URLSearchParams(query) };
}

// Absolute, native path of the database file.
function resolveDatabasePath(raw, baseDir = SCHEMA_DIR) {
    if (!isSqliteUrl(raw)) throw new Error('DATABASE_URL must start with file: (a SQLite database file).');

    let { pathPart } = splitUrl(raw);

    // file:///C:/x/y.db  ->  C:/x/y.db
    pathPart = pathPart.replace(/^\/\/\/?(?=[A-Za-z]:)/, '');

    try {
        pathPart = decodeURIComponent(pathPart);
    } catch {
        // keep as written
    }

    if (!pathPart) throw new Error('DATABASE_URL has no file path after file:.');

    return path.resolve(baseDir, pathPart);
}

// The URL given to Prisma at run time: an absolute path, one connection (SQLite has one writer, and the
// per-connection settings must stay in force) and a 30 second wait when the file is briefly busy.
function runtimeUrl(raw, baseDir = SCHEMA_DIR) {
    const file = resolveDatabasePath(raw, baseDir).replace(/\\/g, '/');
    const { params } = splitUrl(raw);

    if (!params.has('connection_limit')) params.set('connection_limit', '1');
    if (!params.has('socket_timeout')) params.set('socket_timeout', '30');
    if (!params.has('pool_timeout')) params.set('pool_timeout', '30');

    return `file:${file}?${params.toString()}`;
}

const isInSyncedFolder = file => SYNCED_FOLDER.test(String(file));

// Short non-reversible tag of which database file a process uses, to compare environments without
// revealing the path. Equal tags mean the same file path.
function databaseTag(raw, baseDir = SCHEMA_DIR) {
    try {
        return crypto.createHash('sha256').update(resolveDatabasePath(raw, baseDir).replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 8);
    } catch {
        return null;
    }
}

module.exports = { SCHEMA_DIR, isSqliteUrl, resolveDatabasePath, runtimeUrl, isInSyncedFolder, databaseTag };
