const express = require('express');
const rateLimit = require('express-rate-limit');

const authController = require('./auth.controller');

const { authenticate } = require('../../middleware/auth.middleware');

const {
    requirePasswordChangeCompleted
} = require('../../middleware/password-change.middleware');

const router = express.Router();

// Login rate limiter
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many login attempts. Please try again later.'
    }
});

// Public authentication endpoints
router.post('/login', loginLimiter, authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);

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
    authController.changePassword
);

module.exports = router;