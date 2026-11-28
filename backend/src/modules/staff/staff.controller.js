const staffService = require('./staff.service');
const { createStaffSchema } = require('../../validators/staff.validator');

// Register a doctor or nurse
async function createStaff(req, res, next) {
    try {
        const validation = createStaffSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                success: false,
                message: 'Invalid staff details.',
                errors: validation.error.flatten()
            });
        }

        const staff = await staffService.createStaff(
            validation.data,
            req.user.id
        );

        return res.status(201).json({
            success: true,
            message: 'Staff member registered successfully.',
            data: staff
        });
    } catch (error) {
        console.error('STAFF REGISTRATION ERROR:', error);
        next(error);
    }
}

// Get all doctors and nurses
async function listStaff(req, res, next) {
    try {
        const staff = await staffService.getStaff();

        return res.status(200).json({
            success: true,
            count: staff.length,
            data: staff
        });
    } catch (error) {
        next(error);
    }
}

// Get active departments
async function listDepartments(req, res, next) {
    try {
        const departments = await staffService.getDepartments();

        return res.status(200).json({
            success: true,
            count: departments.length,
            data: departments
        });
    } catch (error) {
        next(error);
    }
}

module.exports = {
    createStaff,
    listStaff,
    listDepartments
};