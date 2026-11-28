const appointmentService = require('./appointments.service');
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
        const error = new Error('Validation failed.');
        error.status = 400;
        error.details = result.error.flatten();
        throw error;
    }

    return result.data;
}

function asyncHandler(fn) {
    return (req, res, next) => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}

exports.getAppointments = asyncHandler(async (req, res) => {
    const filters = { ...req.query };

    if (req.permissionScope === 'ASSIGNED' && req.user.employeeId) {
        filters.doctorId = req.user.employeeId;
    }

    const result = await appointmentService.getAppointments(filters);

    res.json({
        success: true,
        ...result
    });
});

exports.getAppointmentById = asyncHandler(async (req, res) => {
    const appointment = await appointmentService.getAppointmentById(
        req.params.id
    );

    if (
        req.permissionScope === 'ASSIGNED' &&
        appointment.doctorId !== req.user.employeeId
    ) {
        return res.status(403).json({
            success: false,
            message: 'You cannot access this appointment.'
        });
    }

    res.json({
        success: true,
        data: appointment
    });
});

exports.createAppointment = asyncHandler(async (req, res) => {
    const data = validate(createAppointmentSchema, req.body);

    const appointment = await appointmentService.createAppointment(
        data,
        req.user.id
    );

    res.status(201).json({
        success: true,
        message: 'Appointment booked successfully.',
        data: appointment
    });
});

exports.updateAppointment = asyncHandler(async (req, res) => {
    const data = validate(updateAppointmentSchema, req.body);

    const appointment = await appointmentService.updateAppointment(
        req.params.id,
        data,
        req.user.id
    );

    res.json({
        success: true,
        message: 'Appointment updated successfully.',
        data: appointment
    });
});

exports.cancelAppointment = asyncHandler(async (req, res) => {
    const data = validate(cancelAppointmentSchema, req.body);

    const appointment = await appointmentService.cancelAppointment(
        req.params.id,
        data.cancelReason,
        req.user.id
    );

    res.json({
        success: true,
        message: 'Appointment cancelled successfully.',
        data: appointment
    });
});

exports.rescheduleAppointment = asyncHandler(async (req, res) => {
    const data = validate(rescheduleAppointmentSchema, req.body);

    const appointment = await appointmentService.rescheduleAppointment(
        req.params.id,
        data,
        req.user.id
    );

    res.json({
        success: true,
        message: 'Appointment rescheduled successfully.',
        data: appointment
    });
});

exports.updateAppointmentStatus = asyncHandler(async (req, res) => {
    const data = validate(updateStatusSchema, req.body);

    const appointment = await appointmentService.updateAppointmentStatus(
        req.params.id,
        data.status,
        data.reason,
        req.user.id
    );

    res.json({
        success: true,
        message: 'Appointment status updated successfully.',
        data: appointment
    });
});

exports.getAvailableDoctors = asyncHandler(async (req, res) => {
    const doctors = await appointmentService.getAvailableDoctors();

    res.json({
        success: true,
        count: doctors.length,
        data: doctors
    });
});
