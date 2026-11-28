function requirePasswordChangeCompleted(req, res, next) {
    if (req.user && req.user.mustChangePassword) {
        return res.status(403).json({
            success: false,
            message: 'Please change your password before accessing hospital services.',
            code: 'PASSWORD_CHANGE_REQUIRED'
        });
    }

    next();
}

module.exports = {
    requirePasswordChangeCompleted
};