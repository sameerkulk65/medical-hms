const { z } = require('zod');
const {
    NAME_PATTERN,
    GMAIL_PATTERN,
    NAME_MESSAGE,
    GMAIL_MESSAGE
} = require('../utils/validation-rules');

// bcrypt only uses the first 72 bytes of a password
const MAX_PASSWORD_BYTES = 72;

// Login validation
const loginSchema = z.object({
    email: z
        .string()
        .trim()
        .email('Please enter a valid email address')
        .max(254)
        .transform(value => value.toLowerCase()),

    password: z
        .string()
        .min(1, 'Password is required')
        .max(128, 'Password is too long'),

    // Which sign-in page was used. Optional, so older clients keep working.
    portal: z.enum(['admin', 'staff']).optional()
});

// Change password validation
const changePasswordSchema = z.object({
    currentPassword: z
        .string()
        .min(1, 'Current password is required')
        .max(128, 'Current password is too long'),

    newPassword: z
        .string()
        .min(12, 'New password must contain at least 12 characters')
        .refine(
            value => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES,
            'New password is too long (maximum 72 bytes)'
        ),

    confirmPassword: z
        .string()
        .min(1, 'Please confirm your new password')
}).refine(
    data => data.newPassword === data.confirmPassword,
    {
        message: 'New passwords do not match',
        path: ['confirmPassword']
    }
).refine(
    data => data.currentPassword !== data.newPassword,
    {
        message: 'New password must differ from current password',
        path: ['newPassword']
    }
);

// Shared password rule for registration and reset (same as changing a password)
const newPasswordField = z
    .string()
    .min(12, 'Password must contain at least 12 characters')
    .refine(
        value => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES,
        'Password is too long (maximum 72 bytes)'
    );

const emailField = z
    .string()
    .trim()
    .email('Please enter a valid email address')
    .max(254)
    .transform(value => value.toLowerCase());

const registerEmailField = z
    .string()
    .trim()
    .email('Please enter a valid email address')
    .max(254)
    .regex(GMAIL_PATTERN, GMAIL_MESSAGE)
    .transform(value => value.toLowerCase());

const registerSchema = z.object({
    fullName: z
        .string()
        .trim()
        .min(2, 'Enter your full name')
        .max(100, 'Name is too long')
        .regex(NAME_PATTERN, NAME_MESSAGE),
    email: registerEmailField,
    password: newPasswordField,
    confirmPassword: z.string().min(1, 'Please confirm your password')
}).refine(data => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword']
});

const forgotPasswordSchema = z.object({ email: emailField });

const resetTokenField = z
    .string()
    .trim()
    .min(20, 'This reset link is not valid')
    .max(200, 'This reset link is not valid')
    .regex(/^[A-Za-z0-9_-]+$/, 'This reset link is not valid');

const verifyResetSchema = z.object({ token: resetTokenField });

const resetPasswordSchema = z.object({
    token: resetTokenField,
    newPassword: newPasswordField,
    confirmPassword: z.string().min(1, 'Please confirm your new password')
}).refine(data => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword']
});

module.exports = {
    loginSchema,
    changePasswordSchema,
    registerSchema,
    forgotPasswordSchema,
    verifyResetSchema,
    resetPasswordSchema
};
