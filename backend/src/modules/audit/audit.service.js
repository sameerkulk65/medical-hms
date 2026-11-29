const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { dayRangeInTimeZone, getHospitalTimeZone } = require('../../utils/time');

// Read-only access to audit_logs. Nothing in this module writes, updates or
// deletes an audit entry.

const EXPORT_LIMIT = 5000;
const FACET_DAYS = 90;

const LIST_SELECT = {
    id: true,
    actorId: true,
    actorName: true,
    actorRole: true,
    action: true,
    entityType: true,
    entityId: true,
    summary: true,
    ipAddress: true,
    createdAt: true
};

// Any value stored under a key that looks sensitive is replaced, whatever its
// depth. Audit rows should never hold secrets, but a viewer must not be the
// place where one leaks if a future writer makes a mistake.
const SENSITIVE_KEY = /pass(word|wd)?|hash|token|secret|otp|authorization|cookie/i;

function redact(value, depth = 0) {
    if (value === null || value === undefined) return value;
    if (depth > 6) return '[truncated]';
    if (Array.isArray(value)) return value.slice(0, 200).map(item => redact(item, depth + 1));

    if (typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? '[redacted]' : redact(item, depth + 1)])
        );
    }

    return value;
}

// "2026-11-29" means the whole hospital-local day; a full timestamp is used as is.
function boundary(text, edge) {
    if (!text) return undefined;

    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        const range = dayRangeInTimeZone(new Date(`${text}T12:00:00Z`), getHospitalTimeZone());

        return edge === 'from' ? range.start : new Date(range.end.getTime() - 1);
    }

    const date = new Date(text);

    if (Number.isNaN(date.getTime())) throw new HttpError(400, `Invalid ${edge} date.`);

    return date;
}

function buildWhere(filters) {
    const where = {};
    const from = boundary(filters.from, 'from');
    const to = boundary(filters.to, 'to');

    if (from && to && from > to) throw new HttpError(400, 'The start date is after the end date.');
    if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };

    if (filters.action) where.action = filters.action;
    if (filters.entityType) where.entityType = filters.entityType;
    if (filters.actorId) where.actorId = filters.actorId;

    if (filters.q) {
        where.OR = [
            { summary: { contains: filters.q, mode: 'insensitive' } },
            { actorName: { contains: filters.q, mode: 'insensitive' } },
            { entityId: { contains: filters.q, mode: 'insensitive' } }
        ];
    }

    return where;
}

async function list(filters) {
    const where = buildWhere(filters);
    const [rows, total] = await Promise.all([
        prisma.auditLog.findMany({
            where,
            select: LIST_SELECT,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            skip: (filters.page - 1) * filters.limit,
            take: filters.limit
        }),
        prisma.auditLog.count({ where })
    ]);

    return { rows, total };
}

async function get(id) {
    const entry = await prisma.auditLog.findUnique({ where: { id } });

    if (!entry) throw new HttpError(404, 'Audit entry not found.');

    return { ...entry, before: redact(entry.before), after: redact(entry.after) };
}

// Values for the filter drop-downs, from recent activity so the query stays cheap.
async function facets() {
    const since = new Date(Date.now() - FACET_DAYS * 24 * 3600 * 1000);
    const [actions, entityTypes] = await Promise.all([
        prisma.auditLog.groupBy({ by: ['action'], where: { createdAt: { gte: since } }, _count: { _all: true }, orderBy: { action: 'asc' } }),
        prisma.auditLog.groupBy({ by: ['entityType'], where: { createdAt: { gte: since } }, _count: { _all: true }, orderBy: { entityType: 'asc' } })
    ]);

    return {
        days: FACET_DAYS,
        actions: actions.map(item => item.action),
        entityTypes: entityTypes.map(item => item.entityType)
    };
}

// A cell that starts with = + - @ (or a tab/CR) would be run as a formula by a
// spreadsheet, so it is prefixed with an apostrophe. Quotes are doubled.
function csvCell(value) {
    let text = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);

    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;

    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function exportCsv(filters) {
    const where = buildWhere(filters);
    const rows = await prisma.auditLog.findMany({
        where,
        select: LIST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: EXPORT_LIMIT + 1
    });
    const truncated = rows.length > EXPORT_LIMIT;
    const kept = truncated ? rows.slice(0, EXPORT_LIMIT) : rows;
    const header = ['When (UTC)', 'Actor', 'Role', 'Action', 'Entity type', 'Entity id', 'Summary', 'IP address'];
    const lines = [header.join(',')].concat(
        kept.map(row => [row.createdAt, row.actorName, row.actorRole, row.action, row.entityType, row.entityId, row.summary, row.ipAddress].map(csvCell).join(','))
    );

    return { csv: `﻿${lines.join('\r\n')}\r\n`, count: kept.length, truncated };
}

module.exports = { list, get, facets, exportCsv, redact, csvCell, EXPORT_LIMIT };
