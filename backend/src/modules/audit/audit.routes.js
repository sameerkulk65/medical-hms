const express = require('express');
const { z } = require('zod');

const service = require('./audit.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePermission } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse, paging, pageMeta } = require('../../utils/parse');

const router = express.Router();

// Every route here is read-only and needs the audit:read permission, which the
// permission matrix gives to Super Admin and Hospital Admin only.
router.use(authenticate);
router.use(requirePasswordChangeCompleted);
router.use(requirePermission('audit:read'));

const filterSchema = z.object({
    from: z.string().trim().max(40).optional(),
    to: z.string().trim().max(40).optional(),
    action: z.string().trim().max(80).optional(),
    entityType: z.string().trim().max(80).optional(),
    actorId: z.string().uuid().optional(),
    q: z.string().trim().max(100).optional()
});

const listSchema = filterSchema.merge(paging);

router.get('/filters', async (req, res) => {
    res.json({ success: true, data: await service.facets() });
});

// Declared before /:id so "export" is not read as an id.
router.get('/export', async (req, res) => {
    const filters = parse(filterSchema, req.query);
    const { csv, count, truncated } = await service.exportCsv(filters);

    // Exporting is itself recorded: who took a copy, with which filters.
    await recordAudit({
        req,
        action: 'AUDIT_EXPORT',
        entityType: 'AuditLog',
        summary: `Exported ${count} audit entries${truncated ? ' (limit reached)' : ''}`,
        after: { filters: Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), count, truncated }
    });

    res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="audit-log.csv"',
        'Cache-Control': 'no-store',
        'X-Export-Count': String(count),
        'X-Export-Truncated': String(truncated)
    });
    res.send(csv);
});

router.get('/', async (req, res) => {
    const query = parse(listSchema, req.query);
    const { rows, total } = await service.list(query);

    res.json({ success: true, data: rows, pagination: pageMeta(total, query) });
});

router.param('id', validateUuidParam);

router.get('/:id', async (req, res) => {
    res.json({ success: true, data: await service.get(req.params.id) });
});

module.exports = router;
