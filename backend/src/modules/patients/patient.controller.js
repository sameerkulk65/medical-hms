const patientService = require('./patients.service');

const {
    patientCreateSchema,
    patientUpdateSchema
} = require('../../validators/patient.validator');

// Register a new patient
async function createPatient(req, res) {
    const validation = patientCreateSchema.safeParse(req.body);

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            message: 'Please check the patient information.',
            errors: validation.error.issues
        });
    }

    try {
        const patient = await patientService.createPatient(
            validation.data,
            req.user.id
        );

        return res.status(201).json({
            success: true,
            message: 'Patient registered successfully.',
            patient
        });
    } catch (error) {
        console.error('Patient registration error:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to register patient.'
        });
    }
}

// Get all patients
async function listPatients(req, res) {
    try {
        const result = await patientService.listPatients({
            page: req.query.page,
            limit: req.query.limit,
            search: req.query.search || ''
        });

        return res.status(200).json({
            success: true,
            ...result
        });
    } catch (error) {
        console.error('Patient listing error:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve patients.'
        });
    }
}

// Get one patient
async function getPatient(req, res) {
    try {
        const patient = await patientService.getPatientById(req.params.id);

        if (!patient) {
            return res.status(404).json({
                success: false,
                message: 'Patient not found.'
            });
        }

        return res.status(200).json({
            success: true,
            patient
        });
    } catch (error) {
        console.error('Patient retrieval error:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve patient.'
        });
    }
}

// Update patient details
async function updatePatient(req, res) {
    const validation = patientUpdateSchema.safeParse(req.body);

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            message: 'Please check the patient information.',
            errors: validation.error.issues
        });
    }

    try {
        const patient = await patientService.updatePatient(
            req.params.id,
            validation.data
        );

        if (!patient) {
            return res.status(404).json({
                success: false,
                message: 'Patient not found.'
            });
        }

        return res.status(200).json({
            success: true,
            message: 'Patient details updated successfully.',
            patient
        });
    } catch (error) {
        console.error('Patient update error:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to update patient.'
        });
    }
}

// Archive patient (not permanently delete)
async function archivePatient(req, res) {
    try {
        const patient = await patientService.archivePatient(req.params.id);

        if (!patient) {
            return res.status(404).json({
                success: false,
                message: 'Patient not found.'
            });
        }

        return res.status(200).json({
            success: true,
            message: 'Patient record archived successfully.'
        });
    } catch (error) {
        console.error('Patient archive error:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to archive patient.'
        });
    }
}

module.exports = {
    createPatient,
    listPatients,
    getPatient,
    updatePatient,
    archivePatient
};