const authService = require('./auth.service');

const {
    loginSchema,
    changePasswordSchema
} = require('../../validators/auth.validator');

const COOKIE_NAME = 'medicare_refresh_token';

const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/auth'
};

// Set refresh token cookie
function setRefreshCookie(res, token) {
    res.cookie(COOKIE_NAME, token, {
        ...cookieOptions,
        maxAge: 7 * 24 * 60 * 60 * 1000
    });
}

// Remove refresh token from browser
function clearRefreshCookie(res) {
    res.clearCookie(COOKIE_NAME, cookieOptions);
}

// LOGIN
async function login(req, res) {
    try {
        const validation = loginSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                success: false,
                message: 'Please enter a valid email and password.'
            });
        }

        const { email, password } = validation.data;

        const result = await authService.login(
            email,
            password,
            req
        );

        setRefreshCookie(res, result.refreshToken);

        return res.status(200).json({
            success: true,
            message: 'Login successful.',
            accessToken: result.accessToken,
            user: result.user
        });

    } catch (error) {
        console.error('Login error:', error.message);

        const isLocked = error.message.includes('locked');

        return res.status(isLocked ? 423 : 401).json({
            success: false,
            message: isLocked
                ? 'Account temporarily locked. Please try again later.'
                : 'Invalid login credentials or account access is unavailable.'
        });
    }
}

// REFRESH ACCESS TOKEN
async function refresh(req, res) {
    try {
        const refreshToken = req.cookies?.[COOKIE_NAME];

        const result = await authService.refresh(
            refreshToken,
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
        console.error('Token refresh error:', error.message);

        clearRefreshCookie(res);

        return res.status(401).json({
            success: false,
            message: 'Session expired. Please log in again.'
        });
    }
}

// LOGOUT
async function logout(req, res) {
    try {
        const refreshToken = req.cookies?.[COOKIE_NAME];

        await authService.logout(refreshToken);

        clearRefreshCookie(res);

        return res.status(200).json({
            success: true,
            message: 'Logged out successfully.'
        });

    } catch (error) {
        console.error('Logout error:', error.message);

        clearRefreshCookie(res);

        return res.status(500).json({
            success: false,
            message: 'Unable to complete logout.'
        });
    }
}

// CHANGE PASSWORD
async function changePassword(req, res) {
    try {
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
            newPassword
        );

        clearRefreshCookie(res);

        return res.status(200).json({
            success: true,
            message: result.message
        });

    } catch (error) {
        console.error('Password change error:', error.message);

        if (error.message === 'Current password is incorrect.') {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        return res.status(500).json({
            success: false,
            message: 'Unable to change password.'
        });
    }
}

module.exports = {
    login,
    refresh,
    logout,
    changePassword
};