const patientService = require('./patients.service');

const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { patientScopeFilter } = require('../../utils/scope');

const {
    patientCreateSchema,
    patientUpdateSchema
} = require('../../validators/patient.validator');

function scopeWhereFor(req) {
    return patientScopeFilter(req.user, req.permissionScope);
}

function parseBody(schema, body) {
    const result = schema.safeParse(body);

    if (!result.success) {
        throw new HttpError(400, 'Please check the patient information.', {
            details: result.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    return result.data;
}

// Register a new patient (and optionally book an initial appointment at the same time)
async function createPatient(req, res) {
    const { appointment: appointmentInput, ...patientInput } = parseBody(patientCreateSchema, req.body);

    if (appointmentInput) {
        if (!req.user.permissions.some(item => item.key === 'appointments:book')) {
            throw new HttpError(403, 'You do not have permission to book appointments.');
        }

        const { patient, appointment } = await patientService.createPatientWithAppointment(
            patientInput,
            appointmentInput,
            req.user.id
        );

        await recordAudit({
            req,
            action: 'PATIENT_CREATE',
            entityType: 'Patient',
            entityId: patient.id,
            summary: `Registered patient ${patient.uhid}`
        });

        await recordAudit({
            req,
            action: 'APPOINTMENT_BOOK',
            entityType: 'Appointment',
            entityId: appointment.id,
            summary: `Booked appointment ${appointment.appointmentNumber} during registration for ${patient.uhid}`
        });

        return res.status(201).json({
            success: true,
            message: 'Patient registered and appointment booked.',
            patient,
            appointment
        });
    }

    const patient = await patientService.createPatient(patientInput, req.user.id);

    await recordAudit({
        req,
        action: 'PATIENT_CREATE',
        entityType: 'Patient',
        entityId: patient.id,
        summary: `Registered patient ${patient.uhid}`
    });

    return res.status(201).json({
        success: true,
        message: 'Patient registered successfully.',
        patient
    });
}

// Get all patients the caller may see
async function listPatients(req, res) {
    const { page, limit, search, filter } = req.validatedQuery;

    const result = await patientService.listPatients({
        page,
        limit,
        search,
        filter,
        scopeWhere: scopeWhereFor(req)
    });

    await recordAudit({
        req,
        action: 'PATIENT_LIST',
        entityType: 'Patient',
        summary: `Listed ${result.patients.length} patients` +
            (search ? ' (search used)' : '')
    });

    return res.status(200).json({
        success: true,
        ...result
    });
}

// Get one patient
async function getPatient(req, res) {
    const patient = await patientService.getPatientById(
        req.params.id,
        scopeWhereFor(req)
    );

    if (!patient) {
        throw new HttpError(404, 'Patient not found.');
    }

    await recordAudit({
        req,
        action: 'PATIENT_VIEW',
        entityType: 'Patient',
        entityId: patient.id,
        summary: `Viewed patient ${patient.uhid}`
    });

    return res.status(200).json({
        success: true,
        patient
    });
}

// Update patient details
async function updatePatient(req, res) {
    const data = parseBody(patientUpdateSchema, req.body);

    const patient = await patientService.updatePatient(
        req.params.id,
        data,
        scopeWhereFor(req)
    );

    if (!patient) {
        throw new HttpError(404, 'Patient not found.');
    }

    await recordAudit({
        req,
        action: 'PATIENT_UPDATE',
        entityType: 'Patient',
        entityId: patient.id,
        summary: `Updated patient ${patient.uhid}`,
        after: { fields: Object.keys(data) }
    });

    return res.status(200).json({
        success: true,
        message: 'Patient details updated successfully.',
        patient
    });
}

// Archive patient (not permanently delete)
async function archivePatient(req, res) {
    const patient = await patientService.archivePatient(
        req.params.id,
        scopeWhereFor(req)
    );

    if (!patient) {
        throw new HttpError(404, 'Patient not found.');
    }

    await recordAudit({
        req,
        action: 'PATIENT_ARCHIVE',
        entityType: 'Patient',
        entityId: patient.id,
        summary: `Archived patient ${patient.uhid}`
    });

    return res.status(200).json({
        success: true,
        message: 'Patient record archived successfully.'
    });
}

module.exports = {
    createPatient,
    listPatients,
    getPatient,
    updatePatient,
    archivePatient
};
