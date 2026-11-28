const { z } = require('zod');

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
        .max(128, 'Password is too long')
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

module.exports = {
    loginSchema,
    changePasswordSchema
};
