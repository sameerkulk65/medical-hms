const staffService = require('./staff.service');
const { createStaffSchema } = require('../../validators/staff.validator');
const { recordAudit } = require('../../utils/audit');
const { HttpError } = require('../../utils/http-error');

// Register a doctor or nurse
async function createStaff(req, res) {
    const validation = createStaffSchema.safeParse(req.body);

    if (!validation.success) {
        throw new HttpError(400, 'Invalid staff details.', {
            details: validation.error.flatten()
        });
    }

    const staff = await staffService.createStaff(
        validation.data,
        req.user.id
    );

    await recordAudit({
        req,
        action: 'STAFF_CREATE',
        entityType: 'Employee',
        entityId: staff.id,
        summary: `Registered ${staff.type} ${staff.employeeCode}`
    });

    return res.status(201).json({
        success: true,
        message: 'Staff member registered successfully.',
        data: staff
    });
}

// Get all doctors and nurses
async function listStaff(req, res) {
    const staff = await staffService.getStaff();

    await recordAudit({
        req,
        action: 'STAFF_LIST',
        entityType: 'Employee',
        summary: `Listed ${staff.length} staff records`
    });

    return res.status(200).json({
        success: true,
        count: staff.length,
        data: staff
    });
}

// Get active departments
async function listDepartments(req, res) {
    const departments = await staffService.getDepartments();

    return res.status(200).json({
        success: true,
        count: departments.length,
        data: departments
    });
}

// Add a department
async function createDepartment(req, res) {
    const name = String(req.body?.name || '').trim();

    if (name.length < 2 || name.length > 80) {
        throw new HttpError(400, 'Department name must be 2 to 80 characters.');
    }

    const department = await staffService.createDepartment(name);

    await recordAudit({
        req,
        action: 'DEPARTMENT_CREATE',
        entityType: 'Department',
        entityId: department.id,
        summary: `Added department ${department.name}`
    });

    return res.status(201).json({
        success: true,
        message: 'Department added.',
        data: department
    });
}

module.exports = {
    createStaff,
    listStaff,
    listDepartments,
    createDepartment
};
