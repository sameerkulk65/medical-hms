// Date-only columns on SQLite.
//
// In PostgreSQL these 21 columns were DATE columns (@db.Date): a time of day sent by a client was silently dropped.
// SQLite has no date type, so the same columns are now full timestamps and a time of day would be kept. That would
// break comparisons made by date (expiry, assignment end, policy validity, due dates) and CHECK rules such as
// "departure on or after joining". This extension restores the old behaviour at the one place every write passes
// through: whatever is written to these columns becomes midnight UTC of that calendar date.
//
// Reads and filters are not changed. The list below must match the @db.Date columns of the PostgreSQL schema
// (prisma/postgres/schema.prisma); test/sqlite-app.test.js checks that it does.

const DATE_ONLY_FIELDS = {
    Employee: ['dateOfBirth', 'joiningDate', 'departureDate'],
    NurseWardAssignment: ['fromDate', 'toDate'],
    EmploymentHistory: ['effectiveDate'],
    ShiftAssignment: ['date'],
    Attendance: ['date'],
    LeaveRecord: ['startDate', 'endDate'],
    PerformanceReview: ['periodStart', 'periodEnd'],
    Patient: ['dateOfBirth'],
    MedicalHistoryEntry: ['onsetDate'],
    Prescription: ['followUpDate'],
    MedicineBatch: ['expiryDate'],
    Invoice: ['dueDate'],
    Expense: ['expenseDate'],
    PatientInsurance: ['validFrom', 'validTo'],
    DischargeSummary: ['followUpDate']
};

const dateOnlySets = new Map(Object.entries(DATE_ONLY_FIELDS).map(([model, fields]) => [model, new Set(fields)]));

// Midnight UTC of the calendar date. Anything that is not a valid date is returned untouched, so Prisma reports it.
function toMidnightUtc(value) {
    if (value === null || value === undefined) return value;

    const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;

    if (!date || Number.isNaN(date.getTime())) return value;

    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

const isPlain = value => value !== null && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value);
const each = (value, fn) => (Array.isArray(value) ? value.map(fn) : fn(value));

// models: Map of model name -> { fields: Map of field name -> { kind, type } }
function normalizeData(modelName, data, models) {
    if (Array.isArray(data)) return data.map(item => normalizeData(modelName, item, models));
    if (!isPlain(data)) return data;

    const model = models.get(modelName);
    const result = {};

    for (const [key, value] of Object.entries(data)) {
        const field = model && model.fields.get(key);

        if (field && field.kind === 'object') {
            result[key] = normalizeRelation(field.type, value, models);
        } else if (dateOnlySets.get(modelName) && dateOnlySets.get(modelName).has(key)) {
            result[key] = isPlain(value) && 'set' in value ? { ...value, set: toMidnightUtc(value.set) } : toMidnightUtc(value);
        } else {
            result[key] = value;
        }
    }

    return result;
}

// Nested writes: { create }, { createMany: { data } }, { update }, { updateMany }, { upsert }, { connectOrCreate }
function normalizeRelation(modelName, operation, models) {
    if (!isPlain(operation)) return operation;

    const result = { ...operation };
    const data = value => normalizeData(modelName, value, models);
    const withData = item => (isPlain(item) && 'data' in item ? { ...item, data: data(item.data) } : data(item));

    if ('create' in result) result.create = data(result.create);
    if ('createMany' in result && isPlain(result.createMany)) result.createMany = { ...result.createMany, data: data(result.createMany.data) };
    if ('update' in result) result.update = each(result.update, withData);
    if ('updateMany' in result) result.updateMany = each(result.updateMany, withData);
    if ('upsert' in result) result.upsert = each(result.upsert, item => ({ ...item, create: data(item.create), update: data(item.update) }));
    if ('connectOrCreate' in result) result.connectOrCreate = each(result.connectOrCreate, item => ({ ...item, create: data(item.create) }));

    return result;
}

function normalizeArgs(modelName, operation, args, models) {
    if (!isPlain(args)) return args;

    switch (operation) {
        case 'create':
        case 'createMany':
        case 'createManyAndReturn':
        case 'update':
        case 'updateMany':
        case 'updateManyAndReturn':
            return { ...args, data: normalizeData(modelName, args.data, models) };
        case 'upsert':
            return { ...args, create: normalizeData(modelName, args.create, models), update: normalizeData(modelName, args.update, models) };
        default:
            return args;
    }
}

// Builds the Prisma client extension. `Prisma` is the namespace exported by the generated client.
function dateOnlyExtension(Prisma) {
    const models = new Map(Prisma.dmmf.datamodel.models.map(model => [model.name, { fields: new Map(model.fields.map(field => [field.name, field])) }]));

    return Prisma.defineExtension({
        name: 'date-only-columns',
        query: {
            $allModels: {
                $allOperations({ model, operation, args, query }) {
                    return query(normalizeArgs(model, operation, args, models));
                }
            }
        }
    });
}

module.exports = { DATE_ONLY_FIELDS, toMidnightUtc, normalizeData, normalizeArgs, dateOnlyExtension };
