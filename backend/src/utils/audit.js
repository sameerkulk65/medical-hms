const prisma = require('../config/database');

// Writes one row to audit_logs. Auditing must never break a request, so every
// failure is logged and swallowed. Do not pass patient data in `before`/`after`:
// record field names and ids only.
async function recordAudit({
    req,
    actor,
    action,
    entityType,
    entityId = null,
    summary = null,
    before = undefined,
    after = undefined
}) {
    try {
        const who = actor || (req && req.user) || null;

        await prisma.auditLog.create({
            data: {
                actorId: who ? who.id : null,
                actorName: who ? who.displayName || null : null,
                actorRole: who ? who.role || null : null,
                action,
                entityType,
                entityId: entityId ? String(entityId) : null,
                summary,
                ...(before !== undefined ? { before } : {}),
                ...(after !== undefined ? { after } : {}),
                ipAddress: req && req.ip ? req.ip : null
            }
        });
    } catch (error) {
        console.error(
            `Audit log write failed (${action} ${entityType}):`,
            error.message
        );
    }
}

module.exports = { recordAudit };
