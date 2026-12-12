const appointmentService = require('./appointments.service');

const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { canAccessAppointment, scopeOf, patientScopeFilter } = require('../../utils/scope');

const {
    createAppointmentSchema,
    updateAppointmentSchema,
    cancelAppointmentSchema,
    rescheduleAppointmentSchema,
    updateStatusSchema
} = require('../../validators/appointment.validator');

function validate(schema, body) {
    const result = schema.safeParse(body);

    if (!result.success) {
        throw new HttpError(400, 'Validation failed.', {
            details: result.error.flatten()
        });
    }

    return result.data;
}

function forbidden() {
    return new HttpError(403, 'You cannot access this appointment.');
}

// Loads the appointment and checks the caller's permission scope against it.
async function loadAccessible(req) {
    const ref = await appointmentService.getAppointmentRef(req.params.id);

    if (!canAccessAppointment(req.user, req.permissionScope, ref)) {
        throw forbidden();
    }

    return ref;
}

function audit(req, action, appointment, summary) {
    return recordAudit({
        req,
        action,
        entityType: 'Appointment',
        entityId: appointment.id,
        summary
    });
}

exports.getAppointments = async (req, res) => {
    const filters = { ...req.validatedQuery };

    if (req.permissionScope === 'ASSIGNED') {
        // A doctor sees only their own appointments. Without a linked
        // employee record nothing can be "assigned", so fail closed.
        if (!req.user.employeeId) throw forbidden();

        filters.doctorId = req.user.employeeId;
    } else if (req.permissionScope !== 'ALL') {
        throw forbidden();
    }

    const result = await appointmentService.getAppointments(filters);

    res.json({
        success: true,
        ...result
    });
};

exports.getAppointmentById = async (req, res) => {
    await loadAccessible(req);

    const appointment = await appointmentService.getAppointmentById(
        req.params.id
    );

    await audit(
        req,
        'APPOINTMENT_VIEW',
        appointment,
        `Viewed appointment ${appointment.appointmentNumber}`
    );

    res.json({
        success: true,
        data: appointment
    });
};

exports.getPrescriptionSheet = async (req, res) => {
    const ref = await loadAccessible(req);
    const rxScope = scopeOf(req.user, 'prescriptions:read');
    const patientScope = scopeOf(req.user, 'patients:read');

    if (rxScope === 'ASSIGNED' || patientScope === 'ASSIGNED') {
        const scopedFilter = patientScopeFilter(req.user, 'ASSIGNED');
        const allowed = await appointmentService.patientMatchesFilter(ref.patientId, scopedFilter);
        if (!allowed) throw forbidden();
    }

    const data = await appointmentService.getAppointmentPrescriptionSheet(req.params.id);

    res.json({
        success: true,
        data
    });
};

exports.createAppointment = async (req, res) => {
    const data = validate(createAppointmentSchema, req.body);

    // Booking is permitted for any doctor with `appointments:book`; an
    // ASSIGNED scope may only book for the caller's own calendar.
    if (
        req.permissionScope === 'ASSIGNED' &&
        data.doctorId !== req.user.employeeId
    ) {
        throw forbidden();
    }

    if (req.permissionScope !== 'ALL' && req.permissionScope !== 'ASSIGNED') {
        throw forbidden();
    }

    const appointment = await appointmentService.createAppointment(
        data,
        req.user.id
    );

    await audit(
        req,
        'APPOINTMENT_CREATE',
        appointment,
        `Booked appointment ${appointment.appointmentNumber}`
    );

    res.status(201).json({
        success: true,
        message: 'Appointment booked successfully.',
        data: appointment
    });
};

exports.updateAppointment = async (req, res) => {
    const data = validate(updateAppointmentSchema, req.body);

    await loadAccessible(req);

    const appointment = await appointmentService.updateAppointment(
        req.params.id,
        data,
        req.user.id
    );

    await recordAudit({
        req,
        action: 'APPOINTMENT_UPDATE',
        entityType: 'Appointment',
        entityId: appointment.id,
        summary: `Edited appointment ${appointment.appointmentNumber}`,
        after: { fields: Object.keys(data) }
    });

    res.json({
        success: true,
        message: 'Appointment updated successfully.',
        data: appointment
    });
};

exports.cancelAppointment = async (req, res) => {
    const data = validate(cancelAppointmentSchema, req.body);

    await loadAccessible(req);

    const appointment = await appointmentService.cancelAppointment(
        req.params.id,
        data.cancelReason,
        req.user.id
    );

    await audit(
        req,
        'APPOINTMENT_CANCEL',
        appointment,
        `Cancelled appointment ${appointment.appointmentNumber}`
    );

    res.json({
        success: true,
        message: 'Appointment cancelled successfully.',
        data: appointment
    });
};

exports.rescheduleAppointment = async (req, res) => {
    const data = validate(rescheduleAppointmentSchema, req.body);

    await loadAccessible(req);

    const appointment = await appointmentService.rescheduleAppointment(
        req.params.id,
        data,
        req.user.id
    );

    await audit(
        req,
        'APPOINTMENT_RESCHEDULE',
        appointment,
        `Rescheduled to appointment ${appointment.appointmentNumber}`
    );

    res.json({
        success: true,
        message: 'Appointment rescheduled successfully.',
        data: appointment
    });
};

exports.updateAppointmentStatus = async (req, res) => {
    const data = validate(updateStatusSchema, req.body);

    await loadAccessible(req);

    const appointment = await appointmentService.updateAppointmentStatus(
        req.params.id,
        data.status,
        data.reason,
        req.user.id
    );

    await audit(
        req,
        'APPOINTMENT_STATUS',
        appointment,
        `Appointment ${appointment.appointmentNumber} set to ${data.status}`
    );

    res.json({
        success: true,
        message: 'Appointment status updated successfully.',
        data: appointment
    });
};

exports.getAvailableDoctors = async (req, res) => {
    const doctors = await appointmentService.getAvailableDoctors();

    res.json({
        success: true,
        count: doctors.length,
        data: doctors
    });
};
