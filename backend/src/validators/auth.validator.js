const { z } = require('zod');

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
        .min(1, 'Current password is required'),

    newPassword: z
        .string()
        .min(12, 'New password must contain at least 12 characters')
        .max(72, 'New password is too long'),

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