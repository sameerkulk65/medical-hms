const express = require('express');
const { z } = require('zod');

const service = require('./documents.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse, paging, pageMeta } = require('../../utils/parse');

const router = express.Router();

router.param('id', validateUuidParam);
router.param('patientId', validateUuidParam);
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

const optionalText = max => z.string().trim().max(max).optional().transform(value => value || null);
const optionalId = z.string().uuid().optional().nullable().or(z.literal('').transform(() => null));

function audit(req, action, entityId, summary) {
    return recordAudit({ req, action, entityType: 'PatientDocument', entityId, summary });
}

function requireCategoryManager(req, res, next) {
    const allowed = req.user?.permissions?.some(item => service.CATEGORY_MANAGE_PERMISSIONS.includes(item.key));

    if (!allowed) {
        recordAudit({
            req,
            action: 'PERMISSION_DENIED',
            entityType: 'PatientDocumentCategory',
            summary: `${req.method} ${req.baseUrl}${req.path} needs document upload permission`
        });
        return res.status(403).json({ success: false, message: 'You do not have permission to manage document categories.' });
    }

    return next();
}

router.get('/categories', async (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    const data = await service.listDynamicCategories({ includeInactive });

    res.json({ success: true, data, maxBytes: service.MAX_BYTES, accepted: ['PDF', 'JPG', 'JPEG', 'PNG'] });
});

router.post('/categories', requireCategoryManager, preventReadOnlyWrites, async (req, res) => {
    const { label } = parse(z.object({ label: z.string().trim().min(2, 'Category name is required').max(80) }), req.body || {});
    const created = await service.createCategory(label);

    audit(req, 'DOCUMENT_CATEGORY_CREATE', created.value, `Added document category: ${created.label}`);
    res.status(201).json({ success: true, message: 'Document category added.', data: created });
});

router.patch('/categories/:key', requireCategoryManager, preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        label: z.string().trim().min(2).max(80).optional(),
        isActive: z.boolean().optional()
    }), req.body || {});
    const updated = await service.updateCategory(req.params.key, body);

    audit(req, 'DOCUMENT_CATEGORY_UPDATE', updated.value, `Updated document category: ${updated.label}`);
    res.json({ success: true, message: 'Document category updated.', data: updated });
});

router.delete('/categories/:key', requireCategoryManager, preventReadOnlyWrites, async (req, res) => {
    const result = await service.removeCategory(req.params.key);

    audit(req, 'DOCUMENT_CATEGORY_REMOVE', req.params.key, `Removed document category: ${req.params.key}`);
    res.json({ success: true, message: 'Document category removed.', data: result });
});

// All patients' documents in one searchable list (only what the caller may read).
router.get('/library', async (req, res) => {
    const query = parse(paging.extend({
        category: z.string().trim().min(1).max(80).optional(),
        search: z.string().trim().max(100).optional()
    }), req.query);
    const { data, total } = await service.listLibrary(req.user, query);

    audit(req, 'DOCUMENT_LIST', 'library', 'Document library viewed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

// Counts per record type (registration forms, prescriptions, lab reports...) for the checklist.
router.get('/patient/:patientId/summary', async (req, res) => {
    const data = await service.summaryForPatient(req.user, req.params.patientId);

    audit(req, 'DOCUMENT_SUMMARY', req.params.patientId, 'Patient document checklist viewed');
    res.json({ success: true, data });
});

router.get('/patient/:patientId', async (req, res) => {
    const query = parse(paging.extend({
        category: z.string().trim().min(1).max(80).optional(),
        categories: z.string().trim().max(400).optional().transform(value => (value ? value.split(',').map(item => item.trim()).filter(Boolean) : undefined)),
        search: z.string().trim().max(100).optional(),
        status: z.enum(['AVAILABLE', 'REMOVED']).optional(),
        includeOld: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
        admissionId: z.string().uuid().optional(),
        claimId: z.string().uuid().optional(),
        patientInsuranceId: z.string().uuid().optional(),
        preAuthorizationId: z.string().uuid().optional()
    }), req.query);

    const { data, total } = await service.listForPatient(req.user, req.params.patientId, query);

    audit(req, 'DOCUMENT_LIST', req.params.patientId, 'Patient documents listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

// The file travels as the raw request body (no multipart library needed):
// Content-Type is the file type and X-File-Name carries the URL-encoded name.
router.post(
    '/patient/:patientId',
    preventReadOnlyWrites,
    express.raw({ type: service.ALLOWED_MIME, limit: service.MAX_BYTES }),
    async (req, res) => {
        const meta = parse(z.object({
            category: z.string().trim().min(1, 'Category is required').max(80),
            title: optionalText(150),
            description: optionalText(1000),
            admissionId: optionalId,
            patientInsuranceId: optionalId,
            preAuthorizationId: optionalId,
            claimId: optionalId
        }), req.query);

        const created = await service.upload(
            req.user,
            req.params.patientId,
            meta,
            { buffer: req.body, contentType: req.headers['content-type'], fileName: req.headers['x-file-name'] },
            req
        );

        audit(req, 'DOCUMENT_UPLOAD', created.id, `Uploaded ${created.category}`);
        res.status(201).json({ success: true, message: 'Document uploaded.', data: created });
    }
);

// Replace a document with a new file. The old one is kept as the previous version (never overwritten or deleted).
router.post(
    '/:id/replace',
    preventReadOnlyWrites,
    express.raw({ type: service.ALLOWED_MIME, limit: service.MAX_BYTES }),
    async (req, res) => {
        const meta = parse(z.object({
            reason: z.string().trim().min(3, 'A reason is required').max(300),
            title: optionalText(150)
        }), req.query);

        const created = await service.replace(
            req.user,
            req.params.id,
            meta,
            { buffer: req.body, contentType: req.headers['content-type'], fileName: req.headers['x-file-name'] },
            req
        );

        audit(req, 'DOCUMENT_REPLACE', created.id, `Document replaced by version ${created.version}: ${meta.reason}`);
        res.status(201).json({ success: true, message: `New version ${created.version} saved. The previous version is kept.`, data: created });
    }
);

router.get('/:id/versions', async (req, res) => {
    const data = await service.versions(req.user, req.params.id, req);

    res.json({ success: true, data });
});

router.get('/:id', async (req, res) => {
    const detail = await service.getDetail(req.user, req.params.id, req);

    res.json({ success: true, data: detail });
});

// Files are served only here, after the permission and patient-scope check.
router.get('/:id/file', async (req, res) => {
    const { disposition } = parse(z.object({ disposition: z.enum(['inline', 'attachment']).default('inline') }), req.query);
    const file = await service.openFile(req.user, req.params.id, disposition === 'attachment' ? 'DOWNLOAD' : 'VIEW', req);

    audit(req, disposition === 'attachment' ? 'DOCUMENT_DOWNLOAD' : 'DOCUMENT_VIEW', req.params.id, 'Document opened');

    const asciiName = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');

    res.set({
        'Content-Type': file.mime,
        'Content-Length': String(file.size),
        'Content-Disposition': `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'"
    });

    // Headers are set above; stop sendFile from adding public caching or an ETag.
    res.sendFile(file.path, { cacheControl: false, etag: false, lastModified: false }, error => {
        if (error && !res.headersSent) res.status(404).json({ success: false, message: 'The stored file could not be read.' });
    });
});

router.delete('/:id', preventReadOnlyWrites, async (req, res) => {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'A reason is required').max(300) }), req.body || {});
    const removed = await service.remove(req.user, req.params.id, reason, req);

    audit(req, 'DOCUMENT_REMOVE', removed.id, `Document removed: ${reason}`);
    res.json({ success: true, message: 'Document removed.' });
});

module.exports = router;
