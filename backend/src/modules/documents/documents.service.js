const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { patientScopeFilter } = require('../../utils/scope');

// ---- Rules ----------------------------------------------------------------------

const MAX_BYTES = 15 * 1024 * 1024; // below the 20 MB database ceiling
const BUCKET = 'patient-documents';

const TYPES = {
    pdf: { mime: 'application/pdf', exts: ['pdf'] },
    jpeg: { mime: 'image/jpeg', exts: ['jpg', 'jpeg'] },
    png: { mime: 'image/png', exts: ['png'] }
};

const ALLOWED_MIME = Object.values(TYPES).map(item => item.mime);

// Names that must never appear anywhere in an uploaded file name ("report.exe.pdf").
const BLOCKED_EXTENSIONS = new Set([
    'exe', 'dll', 'bat', 'cmd', 'com', 'scr', 'msi', 'js', 'mjs', 'cjs', 'vbs', 'vbe', 'ps1', 'psm1', 'sh', 'bash',
    'jar', 'app', 'apk', 'php', 'asp', 'aspx', 'jsp', 'py', 'rb', 'pl', 'html', 'htm', 'svg', 'xml', 'hta', 'lnk', 'reg', 'wsf'
]);

// Document categories a patient file can have, and which permission lets a role
// read or upload each. Insurance files are limited to insurance staff; the
// general clinical categories follow the reports permissions.
const CATEGORY_RULES = {
    PATIENT_ID: { label: 'Patient registration / identification', read: ['reports:read', 'admissions:read'], upload: ['reports:upload', 'admissions:create'] },
    ADMISSION_FORM: { label: 'Admission form', read: ['reports:read', 'admissions:read'], upload: ['admissions:create', 'reports:upload'] },
    ADMISSION_CARD: { label: 'Admission card', read: ['reports:read', 'admissions:read'], upload: ['admissions:create', 'reports:upload'] },
    DISCHARGE_SUMMARY: { label: 'Discharge summary', read: ['reports:read', 'discharge:read'], upload: ['discharge:write', 'reports:upload'] },
    DISCHARGE_CARD: { label: 'Discharge card', read: ['reports:read', 'discharge:read'], upload: ['discharge:write', 'reports:upload'] },
    MEDICAL_REPORT: { label: 'Medical report', read: ['reports:read'], upload: ['reports:upload'] },
    LAB_DOCUMENT: { label: 'Laboratory report', read: ['reports:read', 'lab:read'], upload: ['lab:process', 'reports:upload'] },
    PRESCRIPTION: { label: 'Prescription', read: ['reports:read', 'prescriptions:read'], upload: ['reports:upload', 'prescriptions:write'] },
    SCANNED_RECORD: { label: 'Previous medical record (scanned)', read: ['reports:read'], upload: ['reports:upload'] },
    INSURANCE_DOCUMENT: { label: 'Insurance document', read: ['insurance:read'], upload: ['insurance:manage'] },
    INSURANCE_APPROVAL: { label: 'Insurance approval letter', read: ['insurance:read'], upload: ['insurance:manage'] },
    INSURANCE_CLAIM: { label: 'Insurance claim document', read: ['insurance:read'], upload: ['insurance:manage'] },
    SCAN_REPORT: { label: 'Scan report (X-ray, CT, MRI, ultrasound)', read: ['reports:read'], upload: ['reports:upload'] },
    DIAGNOSIS_REPORT: { label: 'Diagnosis report', read: ['reports:read'], upload: ['reports:upload'] },
    MEDICAL_CERTIFICATE: { label: 'Medical certificate', read: ['reports:read'], upload: ['reports:upload'] },
    CONSENT_FORM: { label: 'Consent form', read: ['reports:read'], upload: ['reports:upload'] },
    OTHER: { label: 'Other medical document', read: ['reports:read'], upload: ['reports:upload'] }
};

const CATEGORIES = Object.keys(CATEGORY_RULES);

const CATEGORY_MANAGE_PERMISSIONS = [
    'reports:upload', 'admissions:create', 'discharge:write',
    'insurance:manage', 'lab:process', 'prescriptions:write', 'patients:update'
];

function listCategories() {
    return CATEGORIES.map(value => ({ value, label: CATEGORY_RULES[value].label }));
}

function hasDynamicCategoryStore() {
    return Boolean(prisma.patientDocumentCategory && typeof prisma.patientDocumentCategory.findMany === 'function');
}

let categorySeedPromise = null;

async function ensureDefaultCategories() {
    if (!hasDynamicCategoryStore()) return null;

    if (categorySeedPromise) return categorySeedPromise;

    const existing = await prisma.patientDocumentCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }]
    });

    if (existing.length > 0) return existing;

    categorySeedPromise = (async () => {
        try {
            const current = await prisma.patientDocumentCategory.findMany({
                orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }]
            });

            if (current.length > 0) return current;

            for (let index = 0; index < CATEGORIES.length; index += 1) {
                const key = CATEGORIES[index];

                await prisma.patientDocumentCategory.create({
                    data: {
                        key,
                        label: CATEGORY_RULES[key].label,
                        baseCategory: key,
                        sortOrder: index,
                        isBuiltIn: true,
                        isActive: true
                    }
                }).catch(() => null);
            }

            return prisma.patientDocumentCategory.findMany({
                orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }]
            });
        } finally {
            categorySeedPromise = null;
        }
    })();

    return categorySeedPromise;
}

function presentCategory(row) {
    return {
        value: row.key,
        label: row.label,
        baseCategory: row.baseCategory,
        isBuiltIn: row.isBuiltIn,
        isActive: row.isActive,
        sortOrder: row.sortOrder
    };
}

async function listDynamicCategories({ includeInactive = false } = {}) {
    const rows = await ensureDefaultCategories();

    if (!rows) {
        return CATEGORIES.map((value, index) => ({
            value,
            label: CATEGORY_RULES[value].label,
            baseCategory: value,
            isBuiltIn: true,
            isActive: true,
            sortOrder: index
        }));
    }

    return rows.filter(row => includeInactive || row.isActive).map(presentCategory);
}

async function getCategoryMap() {
    const rows = await ensureDefaultCategories();

    if (!rows) {
        return Object.fromEntries(CATEGORIES.map(key => [key, { key, label: CATEGORY_RULES[key].label, baseCategory: key, isBuiltIn: true, isActive: true }]));
    }

    return Object.fromEntries(rows.map(row => [row.key, row]));
}

async function resolveCategoryRule(categoryKey, { allowInactive = false } = {}) {
    const key = String(categoryKey || '').trim();

    if (!key) return null;

    if (hasDynamicCategoryStore()) {
        const rows = await ensureDefaultCategories();
        const found = rows.find(row => row.key === key);

        if (found) {
            if (!found.isActive && !allowInactive) return null;

            const base = CATEGORY_RULES[found.baseCategory] ? found.baseCategory : 'OTHER';
            const rules = CATEGORY_RULES[base];

            return {
                key: found.key,
                label: found.label,
                baseCategory: base,
                isCustom: found.key !== base,
                isActive: found.isActive,
                read: rules.read,
                upload: rules.upload
            };
        }

        return null;
    }

    const builtIn = CATEGORY_RULES[key];

    if (!builtIn) return null;

    return {
        key,
        label: builtIn.label,
        baseCategory: key,
        isCustom: false,
        isActive: true,
        read: builtIn.read,
        upload: builtIn.upload
    };
}

async function createCategory(label) {
    if (!hasDynamicCategoryStore()) throw new HttpError(501, 'Dynamic categories are unavailable.');

    const clean = String(label || '').trim();

    if (clean.length < 2 || clean.length > 80) {
        throw new HttpError(400, 'Category name must be between 2 and 80 characters.');
    }

    const rows = await ensureDefaultCategories();
    const existing = rows.find(row => row.label.trim().toLowerCase() === clean.toLowerCase());

    if (existing) {
        if (existing.isActive) {
            throw new HttpError(409, 'A document category with that name already exists.');
        }

        const reactivated = await prisma.patientDocumentCategory.update({
            where: { key: existing.key },
            data: { isActive: true, label: clean }
        });

        return presentCategory(reactivated);
    }

    const slug = clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'DOC';
    const existingKeys = new Set(rows.map(row => row.key));
    let key = `CUSTOM_${slug}`;
    let suffix = 2;

    while (existingKeys.has(key)) {
        key = `CUSTOM_${slug}_${suffix}`;
        suffix += 1;
    }

    const maxOrder = rows.reduce((max, row) => Math.max(max, row.sortOrder || 0), -1);
    const created = await prisma.patientDocumentCategory.create({
        data: {
            key,
            label: clean,
            baseCategory: 'OTHER',
            sortOrder: maxOrder + 1,
            isBuiltIn: false,
            isActive: true
        }
    });

    return presentCategory(created);
}

async function updateCategory(key, { label, isActive }) {
    if (!hasDynamicCategoryStore()) throw new HttpError(501, 'Dynamic categories are unavailable.');

    const rows = await ensureDefaultCategories();
    const current = rows.find(row => row.key === key);

    if (!current) throw new HttpError(404, 'Document category not found.');

    const nextData = {};

    if (label !== undefined) {
        const clean = String(label || '').trim();

        if (clean.length < 2 || clean.length > 80) {
            throw new HttpError(400, 'Category name must be between 2 and 80 characters.');
        }

        const duplicate = rows.find(row => row.key !== key && row.label.trim().toLowerCase() === clean.toLowerCase());

        if (duplicate) throw new HttpError(409, 'Another document category already uses that name.');
        nextData.label = clean;
    }

    if (isActive !== undefined) {
        if (isActive === false && current.isActive) {
            const activeCount = rows.filter(row => row.isActive).length;

            if (activeCount <= 1) {
                throw new HttpError(409, 'At least one document category must remain active.');
            }
        }

        nextData.isActive = Boolean(isActive);
    }

    if (Object.keys(nextData).length === 0) return presentCategory(current);

    const updated = await prisma.patientDocumentCategory.update({
        where: { key },
        data: nextData
    });

    return presentCategory(updated);
}

async function removeCategory(key) {
    if (!hasDynamicCategoryStore()) throw new HttpError(501, 'Dynamic categories are unavailable.');

    const rows = await ensureDefaultCategories();
    const current = rows.find(row => row.key === key);

    if (!current) throw new HttpError(404, 'Document category not found.');

    const activeCount = rows.filter(row => row.isActive).length;

    if (current.isActive && activeCount <= 1) {
        throw new HttpError(409, 'At least one document category must remain active.');
    }

    if (!current.isBuiltIn) {
        const usedCount = await prisma.patientDocument.count({ where: { customCategoryKey: key } });

        if (usedCount === 0) {
            await prisma.patientDocumentCategory.delete({ where: { key } });
            return { key, deleted: true, isActive: false };
        }
    }

    const updated = await prisma.patientDocumentCategory.update({
        where: { key },
        data: { isActive: false }
    });

    return { ...presentCategory(updated), deleted: false };
}

// ---- Storage ------------------------------------------------------------------

function storageRoot() {
    return path.resolve(process.env.DOCUMENT_STORAGE_DIR || path.join(__dirname, '..', '..', '..', 'storage', BUCKET));
}

// Start-up check: the folder exists (created if needed) and this process can write to it. Returns a message, never
// the full path in a warning that might be shown to a user. A folder inside OneDrive is flagged, because syncing
// tools lock and duplicate files.
async function checkStorage() {
    const root = storageRoot();
    const probe = path.join(root, `.write-test-${process.pid}`);

    try {
        await fs.promises.mkdir(root, { recursive: true });
        await fs.promises.writeFile(probe, 'ok', { flag: 'w' });
        await fs.promises.unlink(probe);
    } catch (error) {
        return { ok: false, root, message: `The document storage folder cannot be used (${error.code || 'error'}): ${root}. Check DOCUMENT_STORAGE_DIR in backend/.env and the folder's permissions.` };
    }

    return { ok: true, root, warning: /onedrive|dropbox|google drive/i.test(root) ? 'Document storage is inside a cloud-synced folder. Use a normal folder such as C:\ProgramData\MedicareHMS\documents.' : null };
}

// Resolves a stored key to a path, refusing anything that escapes the storage folder.
function resolveStoragePath(storageKey) {
    const root = storageRoot();
    const full = path.resolve(root, storageKey);

    if (full !== root && !full.startsWith(root + path.sep)) {
        throw new HttpError(500, 'Invalid storage location.');
    }

    return full;
}

// ---- Validation of the uploaded bytes ------------------------------------------

function detectType(buffer) {
    if (buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';

    return null;
}

function cleanFileName(raw) {
    let name = String(raw || '');

    try {
        name = decodeURIComponent(name);
    } catch {
        // keep the raw value
    }

    // Keep only the last path segment and remove control characters.
    name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();

    return name.slice(0, 150);
}

function validateUpload({ buffer, contentType, fileName }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new HttpError(400, 'No file was received.');
    }

    if (buffer.length > MAX_BYTES) {
        throw new HttpError(413, `The file is larger than the ${MAX_BYTES / 1024 / 1024} MB limit.`);
    }

    const name = cleanFileName(fileName);

    if (!name) throw new HttpError(400, 'The file name is missing.');

    const parts = name.toLowerCase().split('.');

    if (parts.length < 2) throw new HttpError(400, 'The file name needs an extension (.pdf, .jpg, .jpeg or .png).');

    if (parts.slice(1).some(part => BLOCKED_EXTENSIONS.has(part))) {
        throw new HttpError(400, 'Executable and script files cannot be uploaded.');
    }

    const extension = parts[parts.length - 1];
    const declared = Object.keys(TYPES).find(key => TYPES[key].mime === String(contentType || '').split(';')[0].trim().toLowerCase());
    const byExtension = Object.keys(TYPES).find(key => TYPES[key].exts.includes(extension));

    if (!byExtension) throw new HttpError(400, 'Only PDF, JPG, JPEG and PNG files are accepted.');

    // The real content decides: the extension and the declared type must agree with it.
    const detected = detectType(buffer);

    if (!detected) throw new HttpError(400, 'The file content is not a valid PDF, JPEG or PNG.');
    if (detected !== byExtension || (declared && declared !== detected)) {
        throw new HttpError(400, 'The file content does not match its extension or declared type.');
    }

    if (detected === 'pdf') {
        const text = buffer.toString('latin1');

        if (/\/(JavaScript|JS|Launch)\b/.test(text)) {
            throw new HttpError(400, 'PDF files with scripts or launch actions are not accepted.');
        }
    }

    return { name, type: detected, mime: TYPES[detected].mime, extension: detected === 'jpeg' ? 'jpg' : detected };
}

// ---- Authorization -----------------------------------------------------------------

function findGrant(user, category, action) {
    const rules = CATEGORY_RULES[category];

    if (!rules) return null;

    let fallback = null;

    for (const key of rules[action]) {
        const held = user.permissions.find(item => item.key === key);

        if (!held) continue;
        if (held.scope === 'ALL') return held;
        if (!fallback) fallback = held;
    }

    return fallback;
}

// Scope check for one patient. Memoised per request by the caller.
async function patientAllowed(user, scope, patientId) {
    if (scope === 'ALL') return true;
    if (scope !== 'ASSIGNED') return false;

    const found = await prisma.patient.findFirst({
        where: { id: patientId, ...patientScopeFilter(user, 'ASSIGNED') },
        select: { id: true }
    });

    return Boolean(found);
}

async function canAccess(user, category, action, patientId) {
    const held = findGrant(user, category, action);

    return held ? patientAllowed(user, held.scope, patientId) : false;
}

async function accessibleCategories(user, action, patientId) {
    const result = [];

    for (const category of CATEGORIES) {
        if (await canAccess(user, category, action, patientId)) result.push(category);
    }

    return result;
}

// ---- Access log ---------------------------------------------------------------------

async function logAccess(documentId, user, action, req) {
    try {
        await prisma.documentAccessLog.create({
            data: {
                documentId,
                userId: user ? user.id : null,
                action,
                ipAddress: req && req.ip ? req.ip : null,
                userAgent: req && req.get ? String(req.get('user-agent') || '').slice(0, 300) || null : null
            }
        });
    } catch (error) {
        console.error('Document access log failed:', error.message);
    }
}

// ---- Operations ----------------------------------------------------------------------

const documentInclude = {
    document: { include: { uploadedBy: { select: { displayName: true } } } }
};

function present(row, categoriesByKey = null) {
    const effectiveCategory = row.customCategoryKey || row.document.category;
    const categoryLabel = categoriesByKey?.[effectiveCategory]?.label || CATEGORY_RULES[effectiveCategory]?.label || effectiveCategory;

    return {
        id: row.document.id,
        patientId: row.patientId,
        title: row.title,
        description: row.description,
        category: effectiveCategory,
        categoryLabel,
        fileName: row.document.fileName,
        mimeType: row.document.mimeType,
        sizeBytes: row.document.sizeBytes,
        status: row.document.status,
        removedAt: row.document.removedAt,
        removeReason: row.document.removeReason,
        uploadedAt: row.document.createdAt,
        uploadedBy: row.document.uploadedBy ? row.document.uploadedBy.displayName : null,
        storageProvider: row.document.storageProvider,
        admissionId: row.admissionId,
        patientInsuranceId: row.patientInsuranceId,
        preAuthorizationId: row.preAuthorizationId,
        claimId: row.claimId,
        version: row.version,
        replacesDocumentId: row.replacesDocumentId,
        replaceReason: row.replaceReason,
        supersededAt: row.supersededAt,
        current: !row.supersededAt
    };
}

async function ensureLinks(patientId, { admissionId, patientInsuranceId, preAuthorizationId, claimId }) {
    const wrong = () => new HttpError(400, 'A linked record does not belong to this patient.');

    if (admissionId && !(await prisma.admission.findFirst({ where: { id: admissionId, patientId }, select: { id: true } }))) throw wrong();
    if (patientInsuranceId && !(await prisma.patientInsurance.findFirst({ where: { id: patientInsuranceId, patientId }, select: { id: true } }))) throw wrong();
    if (preAuthorizationId && !(await prisma.preAuthorization.findFirst({ where: { id: preAuthorizationId, patientId }, select: { id: true } }))) throw wrong();
    if (claimId && !(await prisma.insuranceClaim.findFirst({ where: { id: claimId, patientInsurance: { patientId } }, select: { id: true } }))) throw wrong();
}

// The ten kinds of record a patient file is organised by. A kind may span several
// categories. Billing receipts are not an uploadable category yet (that needs a
// new database value); they are printed from the patient's invoices instead.
const RECORD_TYPES = [
    { key: 'registration', label: 'Registration forms', categories: ['PATIENT_ID'] },
    { key: 'admission', label: 'Admission forms', categories: ['ADMISSION_FORM', 'ADMISSION_CARD'] },
    { key: 'discharge', label: 'Discharge summaries', categories: ['DISCHARGE_SUMMARY', 'DISCHARGE_CARD'] },
    { key: 'prescription', label: 'Doctor prescriptions', categories: ['PRESCRIPTION'] },
    { key: 'lab', label: 'Laboratory reports', categories: ['LAB_DOCUMENT'] },
    { key: 'medical', label: 'Medical reports', categories: ['MEDICAL_REPORT', 'SCAN_REPORT', 'DIAGNOSIS_REPORT'] },
    { key: 'consent', label: 'Consent forms', categories: ['CONSENT_FORM'] },
    { key: 'insurance', label: 'Insurance documents', categories: ['INSURANCE_DOCUMENT', 'INSURANCE_APPROVAL', 'INSURANCE_CLAIM'] },
    { key: 'previous', label: 'Previous medical records', categories: ['SCANNED_RECORD'] },
    { key: 'other', label: 'Other documents', categories: ['OTHER', 'MEDICAL_CERTIFICATE'] }
];

// Counts of available documents per category and record type, limited to what the caller may see.
async function summaryForPatient(user, patientId) {
    const readable = await accessibleCategories(user, 'read', patientId);

    if (readable.length === 0) {
        throw new HttpError(403, "You do not have permission to view this patient's documents.");
    }

    const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true } });

    if (!patient) throw new HttpError(404, 'Patient not found.');

    const uploadable = await accessibleCategories(user, 'upload', patientId);

    if (!hasDynamicCategoryStore()) {
        const counts = Object.fromEntries(await Promise.all(readable.map(async category => [
            category,
            await prisma.patientDocument.count({ where: { patientId, supersededAt: null, document: { category, status: 'AVAILABLE' } } })
        ])));

        const types = RECORD_TYPES
            .map(type => ({
                key: type.key,
                label: type.label,
                categories: type.categories.filter(category => readable.includes(category)),
                uploadCategories: type.categories.filter(category => uploadable.includes(category))
            }))
            .filter(type => type.categories.length > 0)
            .map(type => ({ ...type, count: type.categories.reduce((sum, category) => sum + counts[category], 0) }));

        const categories = readable.map(key => ({
            key,
            value: key,
            label: CATEGORY_RULES[key].label,
            baseCategory: key,
            count: counts[key] || 0,
            canUpload: uploadable.includes(key),
            isBuiltIn: true,
            isActive: true
        }));

        return { types, categories, total: types.reduce((sum, type) => sum + type.count, 0) };
    }

    const [categoryRows, docs] = await Promise.all([
        ensureDefaultCategories(),
        prisma.patientDocument.findMany({
            where: { patientId, supersededAt: null, document: { category: { in: readable }, status: 'AVAILABLE' } },
            select: { customCategoryKey: true, document: { select: { category: true } } }
        })
    ]);

    const countsByKey = {};

    for (const row of docs) {
        const key = row.customCategoryKey || row.document.category;

        countsByKey[key] = (countsByKey[key] || 0) + 1;
    }

    const activeBuiltIn = new Set(categoryRows.filter(row => row.isBuiltIn && row.isActive).map(row => row.key));
    const types = RECORD_TYPES
        .map(type => ({
            key: type.key,
            label: type.label,
            categories: type.categories.filter(category => readable.includes(category)),
            uploadCategories: type.categories.filter(category => uploadable.includes(category) && activeBuiltIn.has(category))
        }))
        .filter(type => type.categories.length > 0)
        .map(type => ({ ...type, count: type.categories.reduce((sum, category) => sum + (countsByKey[category] || 0), 0) }));

    const categories = categoryRows
        .filter(row => readable.includes(row.baseCategory) && (row.isActive || (countsByKey[row.key] || 0) > 0))
        .map(row => ({
            key: row.key,
            value: row.key,
            label: row.label,
            baseCategory: row.baseCategory,
            count: countsByKey[row.key] || 0,
            canUpload: row.isActive && uploadable.includes(row.baseCategory),
            isBuiltIn: row.isBuiltIn,
            isActive: row.isActive
        }));

    const total = Object.values(countsByKey).reduce((sum, count) => sum + count, 0);

    return { types, categories, total };
}

async function listForPatient(user, patientId, { category, categories, search, status, includeOld, page, limit, admissionId, claimId, patientInsuranceId, preAuthorizationId }) {
    // Permission first: a caller with no access learns nothing about whether the patient exists.
    const allowed = await accessibleCategories(user, 'read', patientId);

    if (allowed.length === 0) {
        throw new HttpError(403, 'You do not have permission to view this patient\'s documents.');
    }

    const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true } });

    if (!patient) throw new HttpError(404, 'Patient not found.');

    let categoryFilter = null;
    let docCategoryClause = null;

    if (category) {
        const rule = await resolveCategoryRule(category, { allowInactive: true });

        if (!rule) throw new HttpError(400, 'Unknown document category.');
        if (!allowed.includes(rule.baseCategory)) {
            throw new HttpError(403, 'You do not have permission to view documents in this category.');
        }

        if (rule.isCustom) {
            categoryFilter = { customCategoryKey: rule.key };
            docCategoryClause = rule.baseCategory;
        } else {
            docCategoryClause = rule.key;
            if (hasDynamicCategoryStore()) categoryFilter = { customCategoryKey: null };
        }
    } else {
        // A group of categories (one record type): only those the caller may read are used.
        const requested = categories ? categories.filter(item => CATEGORIES.includes(item)) : null;
        const visible = requested ? requested.filter(item => allowed.includes(item)) : null;

        if (requested && requested.length > 0 && visible.length === 0) {
            throw new HttpError(403, 'You do not have permission to view documents in this category.');
        }

        docCategoryClause = { in: visible && visible.length ? visible : allowed };
    }

    const canSeeRemoved = status === 'REMOVED' && findGrant(user, 'OTHER', 'read') && user.permissions.some(item => item.key === 'patients:archive' && item.scope === 'ALL');
    const where = {
        patientId,
        // a replaced version stays stored and readable, but the list shows the current one (see /:id/versions)
        ...(includeOld ? {} : { supersededAt: null }),
        ...(categoryFilter || {}),
        ...(admissionId ? { admissionId } : {}),
        ...(claimId ? { claimId } : {}),
        ...(patientInsuranceId ? { patientInsuranceId } : {}),
        ...(preAuthorizationId ? { preAuthorizationId } : {}),
        document: {
            category: docCategoryClause,
            status: canSeeRemoved ? 'REMOVED' : 'AVAILABLE'
        },
        ...(search
            ? {
                OR: [
                    { title: { contains: search } },
                    { description: { contains: search } },
                    { document: { fileName: { contains: search } } }
                ]
            }
            : {})
    };

    const [total, rows, categoriesByKey] = await Promise.all([
        prisma.patientDocument.count({ where }),
        prisma.patientDocument.findMany({
            where,
            include: documentInclude,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        }),
        getCategoryMap()
    ]);

    return { data: rows.map(row => present(row, categoriesByKey)), total };
}

// Library across all patients: every current document the caller may read, newest first. Access is decided per
// category exactly as for a single patient (all patients, or only assigned patients for that category).
async function listLibrary(user, { category, search, page, limit }) {
    const grants = CATEGORIES.map(item => ({ item, grant: findGrant(user, item, 'read') })).filter(entry => entry.grant);

    if (grants.length === 0) {
        throw new HttpError(403, 'You do not have permission to view documents.');
    }

    const everyone = grants.filter(entry => entry.grant.scope === 'ALL').map(entry => entry.item);
    const assigned = grants.filter(entry => entry.grant.scope === 'ASSIGNED').map(entry => entry.item);
    const access = [];

    if (everyone.length) access.push({ document: { category: { in: everyone } } });
    if (assigned.length) access.push({ document: { category: { in: assigned } }, patient: patientScopeFilter(user, 'ASSIGNED') });

    const and = [{ OR: access.length ? access : [{ id: '' }] }, { supersededAt: null }, { document: { status: 'AVAILABLE' } }];

    if (category) {
        const rule = await resolveCategoryRule(category, { allowInactive: true });

        if (!rule) throw new HttpError(400, 'Unknown document category.');

        if (rule.isCustom) {
            and.push({ customCategoryKey: rule.key }, { document: { category: rule.baseCategory } });
        } else {
            and.push({ document: { category: rule.key } });
            if (hasDynamicCategoryStore()) and.push({ customCategoryKey: null });
        }
    }

    if (search) {
        and.push({
            OR: [
                { title: { contains: search } },
                { description: { contains: search } },
                { document: { fileName: { contains: search } } },
                { patient: { firstName: { contains: search } } },
                { patient: { lastName: { contains: search } } },
                { patient: { uhid: { contains: search } } }
            ]
        });
    }

    const where = { AND: and };
    const [total, rows, categoriesByKey] = await Promise.all([
        prisma.patientDocument.count({ where }),
        prisma.patientDocument.findMany({
            where,
            include: { ...documentInclude, patient: { select: { firstName: true, lastName: true, uhid: true } } },
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        }),
        getCategoryMap()
    ]);

    return {
        data: rows.map(row => ({
            ...present(row, categoriesByKey),
            patientName: `${row.patient.firstName} ${row.patient.lastName}`.trim(),
            patientUhid: row.patient.uhid
        })),
        total
    };
}

async function upload(user, patientId, meta, file, req) {
    const rule = await resolveCategoryRule(meta.category);

    if (!rule) {
        throw new HttpError(400, 'Please choose an active document category.');
    }

    if (!(await canAccess(user, rule.baseCategory, 'upload', patientId))) {
        throw new HttpError(403, 'You do not have permission to upload this kind of document for this patient.');
    }

    const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true, archivedAt: true } });

    if (!patient) throw new HttpError(404, 'Patient not found.');
    if (patient.archivedAt) throw new HttpError(409, 'Documents cannot be added to an archived patient.');

    const checked = validateUpload(file);

    await ensureLinks(patientId, meta);

    const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const now = new Date();
    const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${checked.extension}`;
    const target = resolveStoragePath(key);

    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, file.buffer, { flag: 'wx', mode: 0o600 });

    try {
        const created = await prisma.$transaction(async tx => {
            const document = await tx.document.create({
                data: {
                    storageProvider: 'local',
                    bucket: BUCKET,
                    storageKey: key,
                    category: rule.baseCategory,
                    fileName: checked.name,
                    mimeType: checked.mime,
                    sizeBytes: file.buffer.length,
                    sha256,
                    uploadedById: user.id
                }
            });

            const link = await tx.patientDocument.create({
                data: {
                    patientId,
                    documentId: document.id,
                    title: meta.title || checked.name,
                    description: meta.description || null,
                    ...(rule.isCustom ? { customCategoryKey: rule.key } : {}),
                    admissionId: meta.admissionId || null,
                    patientInsuranceId: meta.patientInsuranceId || null,
                    preAuthorizationId: meta.preAuthorizationId || null,
                    claimId: meta.claimId || null
                },
                include: documentInclude
            });

            // A discharge summary uploaded for an admission becomes its attached PDF.
            if (rule.baseCategory === 'DISCHARGE_SUMMARY' && meta.admissionId) {
                await tx.dischargeSummary.updateMany({
                    where: { admissionId: meta.admissionId, pdfDocumentId: null },
                    data: { pdfDocumentId: document.id }
                });
            }

            await tx.documentAccessLog.create({
                data: { documentId: document.id, userId: user.id, action: 'UPLOAD', ipAddress: req.ip || null, userAgent: String(req.get('user-agent') || '').slice(0, 300) || null }
            });

            return link;
        });

        const categoriesByKey = await getCategoryMap();

        return present(created, categoriesByKey);
    } catch (error) {
        // Do not leave an orphan file behind when the database write fails.
        await fs.promises.unlink(target).catch(() => {});
        throw error;
    }
}

// Replaces a document with a new file. The old file is NEVER overwritten or deleted: it stays stored and readable as the
// previous version, and the new file is a new document with version + 1. Only the current version can be replaced,
// once (the database allows one successor per document). A reason is required and is kept with the new version.
async function replace(user, id, meta, file, req) {
    const row = await loadForAccess(id);

    // Replacing is uploading a new file of the same kind for the same patient: it needs that same permission and scope.
    if (!(await canAccess(user, row.document.category, 'upload', row.patientId))) {
        await logAccess(id, user, 'DENIED', req);
        throw new HttpError(403, 'You do not have permission to replace this document.');
    }

    if (row.document.status !== 'AVAILABLE') throw new HttpError(409, 'A removed document cannot be replaced. Upload a new document instead.');
    if (row.supersededAt) throw new HttpError(409, 'This version has already been replaced. Open the latest version to replace it.');

    const patient = await prisma.patient.findUnique({ where: { id: row.patientId }, select: { archivedAt: true } });

    if (!patient || patient.archivedAt) throw new HttpError(409, 'Documents cannot be changed for an archived patient.');

    const checked = validateUpload(file);
    const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const now = new Date();
    const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${checked.extension}`;
    const target = resolveStoragePath(key);

    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, file.buffer, { flag: 'wx', mode: 0o600 });

    try {
        const created = await prisma.$transaction(async tx => {
            // Close the old version first, only if it is still the current one: two people replacing at once cannot both win.
            const closed = await tx.patientDocument.updateMany({ where: { id: row.id, supersededAt: null }, data: { supersededAt: now } });

            if (closed.count === 0) throw new HttpError(409, 'This version has already been replaced. Open the latest version to replace it.');

            const document = await tx.document.create({
                data: { storageProvider: 'local', bucket: BUCKET, storageKey: key, category: row.document.category, fileName: checked.name, mimeType: checked.mime, sizeBytes: file.buffer.length, sha256, uploadedById: user.id }
            });

            const link = await tx.patientDocument.create({
                data: {
                    patientId: row.patientId,
                    documentId: document.id,
                    title: meta.title || row.title,
                    description: row.description,
                    ...(row.customCategoryKey ? { customCategoryKey: row.customCategoryKey } : {}),
                    admissionId: row.admissionId,
                    patientInsuranceId: row.patientInsuranceId,
                    preAuthorizationId: row.preAuthorizationId,
                    claimId: row.claimId,
                    version: row.version + 1,
                    replacesDocumentId: row.documentId,
                    replaceReason: meta.reason
                },
                include: documentInclude
            });

            // A discharge summary that pointed at the old PDF now points at the new one (the old file is kept).
            await tx.dischargeSummary.updateMany({ where: { pdfDocumentId: row.documentId }, data: { pdfDocumentId: document.id } });

            const log = action => ({ userId: user.id, action, ipAddress: req.ip || null, userAgent: String(req.get('user-agent') || '').slice(0, 300) || null });

            await tx.documentAccessLog.create({ data: { documentId: row.documentId, ...log('REPLACE') } });
            await tx.documentAccessLog.create({ data: { documentId: document.id, ...log('UPLOAD') } });

            return link;
        });

        const categoriesByKey = await getCategoryMap();

        return present(created, categoriesByKey);
    } catch (error) {
        await fs.promises.unlink(target).catch(() => {});

        if (error && (error.code === 'P2002' || /UNIQUE constraint failed/i.test(String(error.message)))) {
            throw new HttpError(409, 'This version has already been replaced. Open the latest version to replace it.');
        }

        throw error;
    }
}

// Every version of one document, oldest first. Needs the same read permission as the document itself.
async function versions(user, id, req) {
    const start = await getReadable(user, id, req);
    const byDocument = async documentId => prisma.patientDocument.findUnique({ where: { documentId }, include: documentInclude });
    let first = start;

    for (let step = 0; step < 100 && first.replacesDocumentId; step += 1) {
        const earlier = await byDocument(first.replacesDocumentId);

        if (!earlier) break;
        first = earlier;
    }

    const chain = [first];

    for (let step = 0; step < 100; step += 1) {
        const next = await prisma.patientDocument.findFirst({ where: { replacesDocumentId: chain[chain.length - 1].documentId }, include: documentInclude });

        if (!next) break;
        chain.push(next);
    }

    const categoriesByKey = await getCategoryMap();

    return chain.map(item => ({ ...present(item, categoriesByKey), isThis: item.documentId === id }));
}

async function loadForAccess(id) {
    const row = await prisma.patientDocument.findUnique({ where: { documentId: id }, include: documentInclude });

    if (!row) throw new HttpError(404, 'Document not found.');

    return row;
}

// Loads a document and checks the caller may read it. Unauthorised attempts are
// logged against the document and answered with 403.
async function getReadable(user, id, req) {
    const row = await loadForAccess(id);

    if (row.document.status !== 'AVAILABLE') throw new HttpError(404, 'Document not found.');

    if (!(await canAccess(user, row.document.category, 'read', row.patientId))) {
        await logAccess(id, user, 'DENIED', req);
        throw new HttpError(403, 'You do not have permission to open this document.');
    }

    return row;
}

async function getDetail(user, id, req) {
    const row = await getReadable(user, id, req);
    const [history, categoriesByKey] = await Promise.all([
        prisma.documentAccessLog.findMany({
            where: { documentId: id },
            include: { user: { select: { displayName: true, role: { select: { key: true } } } } },
            orderBy: { createdAt: 'desc' },
            take: 100
        }),
        getCategoryMap()
    ]);

    return {
        ...present(row, categoriesByKey),
        history: history.map(item => ({
            id: item.id,
            action: item.action,
            at: item.createdAt,
            by: item.user ? item.user.displayName : 'Unknown',
            role: item.user?.role?.key || null
        }))
    };
}

async function openFile(user, id, action, req) {
    const row = await getReadable(user, id, req);
    const target = resolveStoragePath(row.document.storageKey);

    try {
        await fs.promises.access(target, fs.constants.R_OK);
    } catch {
        throw new HttpError(404, 'The stored file is missing. Please contact an administrator.');
    }

    await logAccess(id, user, action, req);

    return { path: target, mime: row.document.mimeType, name: row.document.fileName, size: row.document.sizeBytes };
}

// Soft removal: the record and the file are kept for audit; the document stops
// being listed or served. (The database refuses to delete document rows.)
async function remove(user, id, reason, req) {
    const row = await loadForAccess(id);

    if (row.document.status === 'REMOVED') throw new HttpError(409, 'This document has already been removed.');

    const mayRemove = user.permissions.some(item => item.key === 'patients:archive' && item.scope === 'ALL');

    if (!mayRemove) {
        await logAccess(id, user, 'DENIED', req);
        throw new HttpError(403, 'Only an administrator can remove patient documents.');
    }

    await prisma.$transaction(async tx => {
        await tx.document.update({ where: { id }, data: { status: 'REMOVED', removedAt: new Date(), removeReason: reason } });
        await tx.documentAccessLog.create({ data: { documentId: id, userId: user.id, action: 'REMOVE', ipAddress: req.ip || null } });
    });

    return { id };
}

module.exports = {
    replace,
    versions,
    checkStorage,
    MAX_BYTES,
    ALLOWED_MIME,
    CATEGORIES,
    CATEGORY_MANAGE_PERMISSIONS,
    listCategories,
    listDynamicCategories,
    createCategory,
    updateCategory,
    removeCategory,
    resolveCategoryRule,
    validateUpload,
    detectType,
    findGrant,
    canAccess,
    RECORD_TYPES,
    summaryForPatient,
    listForPatient,
    listLibrary,
    upload,
    getDetail,
    openFile,
    remove,
    storageRoot
};
