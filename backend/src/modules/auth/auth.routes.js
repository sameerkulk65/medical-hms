const express = require('express');
const rateLimit = require('express-rate-limit');

const authController = require('./auth.controller');

const { authenticate } = require('../../middleware/auth.middleware');
const { requireTrustedOrigin } = require('../../middleware/csrf.middleware');

const {
    requirePasswordChangeCompleted
} = require('../../middleware/password-change.middleware');

const router = express.Router();

function limiter(options) {
    return rateLimit({
        windowMs: 15 * 60 * 1000,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        ...options
    });
}

// Per-IP limit on login attempts. Individual accounts are additionally
// protected by the failed-attempt lockout in the auth service.
const loginLimiter = limiter({
    limit: 20,
    message: {
        success: false,
        message: 'Too many login attempts. Please try again later.'
    }
});

const refreshLimiter = limiter({
    limit: 60,
    message: {
        success: false,
        message: 'Too many session refresh attempts. Please try again later.'
    }
});

// Limits guessing of the current password with a stolen access token.
const changePasswordLimiter = limiter({
    limit: 10,
    keyGenerator: req => `user:${req.user.id}`,
    message: {
        success: false,
        message: 'Too many password change attempts. Please try again later.'
    }
});

// Public authentication endpoints
router.post('/login', loginLimiter, authController.login);
router.post('/refresh', requireTrustedOrigin, refreshLimiter, authController.refresh);
router.post('/logout', requireTrustedOrigin, authController.logout);

// Protected endpoint: current logged-in user
router.get(
    '/me',
    authenticate,
    requirePasswordChangeCompleted,
    (req, res) => {
        res.status(200).json({
            success: true,
            message: 'Authenticated user retrieved successfully.',
            user: req.user
        });
    }
);

// Protected endpoint: change password
router.post(
    '/change-password',
    authenticate,
    changePasswordLimiter,
    authController.changePassword
);

module.exports = router;
