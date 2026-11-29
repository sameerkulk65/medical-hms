const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');

const sessionsService = require('./auth.sessions');
const { HttpError } = require('../../utils/http-error');

const authController = require('./auth.controller');
const recoveryController = require('./auth.recovery.controller');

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

// Registration and recovery are public, so each is limited per IP address.
// (A per-address limit on reset emails sits in the recovery service.)
const registerLimiter = limiter({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    message: { success: false, message: 'Too many registration attempts. Please try again later.' }
});

const forgotLimiter = limiter({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    message: { success: false, message: 'Too many reset requests. Please try again later.' }
});

const resetLimiter = limiter({
    windowMs: 60 * 60 * 1000,
    limit: 30,
    message: { success: false, message: 'Too many password reset attempts. Please try again later.' }
});

// Public authentication endpoints
router.get('/options', recoveryController.options);
router.post('/register', registerLimiter, recoveryController.register);
router.post('/forgot-password', forgotLimiter, recoveryController.forgotPassword);
router.post('/reset-password/verify', resetLimiter, recoveryController.verifyReset);
router.post('/reset-password', resetLimiter, recoveryController.resetPassword);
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

// The caller's own sessions. Ownership is enforced in the sessions module: every
// query is limited to req.user.id. The browser must call these from the app's own origin.
const sessionsLimiter = limiter({
    limit: 60,
    keyGenerator: req => `sessions:${req.user.id}`,
    message: { success: false, message: 'Too many requests. Please try again later.' }
});

router.use('/sessions', authenticate, requirePasswordChangeCompleted, sessionsLimiter);

router.get('/sessions', async (req, res) => {
    const { sessions, currentKnown } = await sessionsService.list(req);

    res.status(200).json({ success: true, data: sessions, currentKnown });
});

// Declared before /sessions/:id so "others" is not read as an id.
router.post('/sessions/revoke-others', requireTrustedOrigin, async (req, res) => {
    const count = await sessionsService.revokeOthers(req);

    res.status(200).json({
        success: true,
        message: count === 0 ? 'There were no other signed-in devices.' : `Signed out ${count} other session${count === 1 ? '' : 's'}.`,
        count
    });
});

router.delete('/sessions/:id', requireTrustedOrigin, async (req, res) => {
    if (!z.string().uuid().safeParse(req.params.id).success) {
        throw new HttpError(400, 'Invalid identifier.');
    }

    await sessionsService.revokeOne(req, req.params.id);

    res.status(200).json({ success: true, message: 'Session ended.' });
});

module.exports = router;
