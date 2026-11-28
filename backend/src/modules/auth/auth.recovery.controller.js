const recovery = require('./auth.recovery.service');

const { parse } = require('../../utils/parse');
const { publicRegistrationEnabled, isMailConfigured } = require('../../config/env');
const {
    registerSchema,
    forgotPasswordSchema,
    verifyResetSchema,
    resetPasswordSchema
} = require('../../validators/auth.validator');

// Tells the login pages which links to offer, so a feature that is switched off
// or not configured is not presented as working.
function options(req, res) {
    res.json({
        success: true,
        registrationEnabled: publicRegistrationEnabled(),
        passwordResetEnabled: isMailConfigured()
    });
}

async function register(req, res) {
    const data = parse(registerSchema, req.body);
    const result = await recovery.register(data, req);

    res.status(201).json({ success: true, message: result.message });
}

async function forgotPassword(req, res) {
    const { email } = parse(forgotPasswordSchema, req.body);

    recovery.requestPasswordReset(email, req);

    // Same answer for every address, registered or not.
    res.json({
        success: true,
        message: `If an account exists for that email, a reset link is on its way. Check your inbox and spam folder. The link works once and expires in ${recovery.RESET_TOKEN_MINUTES} minutes.`
    });
}

async function verifyReset(req, res) {
    const { token } = parse(verifyResetSchema, req.body);
    const result = await recovery.verifyResetToken(token);

    res.json({ success: true, valid: result.valid, expiresAt: result.expiresAt });
}

async function resetPassword(req, res) {
    const data = parse(resetPasswordSchema, req.body);
    const result = await recovery.resetPassword(data, req);

    res.json({ success: true, message: result.message });
}

module.exports = { options, register, forgotPassword, verifyReset, resetPassword };
