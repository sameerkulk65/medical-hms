const authService = require('./auth.service');
const { HttpError } = require('../../utils/http-error');

const {
    loginSchema,
    changePasswordSchema
} = require('../../validators/auth.validator');

const { getCookieOptions } = require('../../config/env');

const COOKIE_NAME = 'medicare_refresh_token';

// Attributes come from COOKIE_SAMESITE / COOKIE_SECURE (see config/env.js): the
// defaults suit a page and API on one address; a separate frontend site needs
// COOKIE_SAMESITE=none over HTTPS.

// Set refresh token cookie
function setRefreshCookie(res, token) {
    res.cookie(COOKIE_NAME, token, {
        ...getCookieOptions(),
        maxAge: 7 * 24 * 60 * 60 * 1000
    });
}

// Remove refresh token from browser
function clearRefreshCookie(res) {
    res.clearCookie(COOKIE_NAME, getCookieOptions());
}

// LOGIN
async function login(req, res) {
    const validation = loginSchema.safeParse(req.body);

    if (!validation.success) {
        throw new HttpError(400, 'Please enter a valid email and password.');
    }

    const { email, password, portal } = validation.data;

    const result = await authService.login(email, password, req, portal);

    setRefreshCookie(res, result.refreshToken);

    return res.status(200).json({
        success: true,
        message: 'Login successful.',
        accessToken: result.accessToken,
        user: result.user
    });
}

// REFRESH ACCESS TOKEN
async function refresh(req, res) {
    try {
        const result = await authService.refresh(
            req.cookies?.[COOKIE_NAME],
            req
        );

        setRefreshCookie(res, result.refreshToken);

        return res.status(200).json({
            success: true,
            message: 'Session refreshed successfully.',
            accessToken: result.accessToken,
            user: result.user
        });
    } catch (error) {
        // Any failure ends the browser session.
        clearRefreshCookie(res);

        if (error instanceof HttpError) throw error;

        console.error('Token refresh error:', error.message);
        throw new HttpError(401, 'Session expired. Please log in again.');
    }
}

// LOGOUT
async function logout(req, res) {
    try {
        await authService.logout(req.cookies?.[COOKIE_NAME]);
    } finally {
        clearRefreshCookie(res);
    }

    return res.status(200).json({
        success: true,
        message: 'Logged out successfully.'
    });
}

// CHANGE PASSWORD
async function changePassword(req, res) {
    const validation = changePasswordSchema.safeParse(req.body);

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            message: 'Invalid password details.',
            errors: validation.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    const { currentPassword, newPassword } = validation.data;

    const result = await authService.changePassword(
        req.user.id,
        currentPassword,
        newPassword,
        req
    );

    clearRefreshCookie(res);

    return res.status(200).json({
        success: true,
        message: result.message
    });
}

module.exports = {
    login,
    refresh,
    logout,
    changePassword
};
