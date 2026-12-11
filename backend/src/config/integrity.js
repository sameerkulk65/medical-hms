// The database-level protections that the SQLite migrations create (see prisma/migrations). The server checks
// at start-up that all of them exist and refuses to run without them, because they are the last line of
// defence for patient records: delete protection, append-only logs, value rules and "only one current ..." rules.
//
// If you add a protection in a migration, add its name here too. test/sqlite-integrity.test.js keeps an
// independent copy of these lists and fails if the two differ.

const TRIGGERS = [
    'trg_doctor_profile_type_insert', 'trg_doctor_profile_type_update', 'trg_nurse_profile_type_insert', 'trg_nurse_profile_type_update',
    'trg_no_delete_employees', 'trg_no_delete_patients', 'trg_no_delete_users', 'trg_no_delete_appointments', 'trg_no_delete_admissions',
    'trg_no_delete_prescriptions', 'trg_no_delete_invoices', 'trg_no_delete_payments', 'trg_no_delete_employment', 'trg_no_delete_documents',
    'trg_no_delete_medical_reports', 'trg_no_delete_patient_documents', 'trg_no_delete_patient_insurance', 'trg_no_delete_insurance_claims',
    'trg_no_delete_preauthorizations', 'trg_no_delete_verifications', 'trg_no_delete_settlements',
    'trg_audit_no_update', 'trg_audit_no_delete', 'trg_doc_access_no_update', 'trg_doc_access_no_delete',
    'trg_claim_events_no_update', 'trg_claim_events_no_delete', 'trg_preauth_events_no_update', 'trg_preauth_events_no_delete',
    'trg_no_delete_critical_flags', 'trg_no_delete_sms', 'trg_no_delete_whatsapp', 'trg_critical_no_reopen', 'trg_critical_identity',
    'trg_docversion_identity', 'trg_docversion_no_unsupersede'
];

const PARTIAL_UNIQUE_INDEXES = [
    'uq_admission_one_open_bed', 'uq_admission_one_open_doctor', 'uq_bed_one_open_allocation',
    'uq_doctor_no_double_booking', 'uq_nurse_one_open_ward', 'uq_patient_one_open_admission', 'uq_critical_one_open', 'uq_document_one_successor'
];

const CHECK_CONSTRAINTS = [
    'ck_rating_1_5', 'ck_batch_qty', 'ck_inventory_qty', 'ck_invoice_amounts', 'ck_line_amounts', 'ck_payment_positive', 'ck_refund_positive',
    'ck_rx_item_positive', 'ck_appt_time_order', 'ck_leave_dates', 'ck_schedule_day', 'ck_rating_range', 'ck_resigned_has_departure',
    'ck_departure_after_joining', 'ck_po_item_one_target', 'ck_stock_one_target', 'ck_line_max_one_source', 'ck_doc_size', 'ck_claim_amounts',
    'ck_preauth_amounts', 'ck_settlement_positive', 'ck_policy_amounts', 'ck_policy_dates', 'ck_reset_token_expiry',
    'ck_critical_resolution', 'ck_sms_attempts', 'ck_whatsapp_attempts', 'ck_doc_version'
];

// Which of the protections are missing from the connected database. Read-only.
async function findMissingProtections(prisma) {
    const rows = await prisma.$queryRawUnsafe("SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'index', 'table')");
    const triggers = new Set(rows.filter(row => row.type === 'trigger').map(row => row.name));
    const indexes = new Set(rows.filter(row => row.type === 'index').map(row => row.name));
    const tableSql = rows.filter(row => row.type === 'table').map(row => row.sql || '').join('\n');

    return {
        triggers: TRIGGERS.filter(name => !triggers.has(name)),
        indexes: PARTIAL_UNIQUE_INDEXES.filter(name => !indexes.has(name)),
        checks: CHECK_CONSTRAINTS.filter(name => !tableSql.includes(`CONSTRAINT "${name}" CHECK`))
    };
}

const totalMissing = missing => missing.triggers.length + missing.indexes.length + missing.checks.length;

module.exports = { TRIGGERS, PARTIAL_UNIQUE_INDEXES, CHECK_CONSTRAINTS, findMissingProtections, totalMissing };
