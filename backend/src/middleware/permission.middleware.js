const { recordAudit } = require('../utils/audit');

// Check whether the logged-in user has a required permission
function requirePermission(permissionKey) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required.'
            });
        }

        const permission = req.user.permissions.find(
            item => item.key === permissionKey
        );

        if (!permission) {
            // Fire and forget: recordAudit never throws.
            recordAudit({
                req,
                action: 'PERMISSION_DENIED',
                entityType: 'Permission',
                summary: `${req.method} ${req.baseUrl}${req.path} needs ${permissionKey}`
            });

            return res.status(403).json({
                success: false,
                message: 'You do not have permission to perform this action.'
            });
        }

        // Store permission scope for the route/controller.
        // Record-level filtering must still be applied by the controller.
        req.permissionScope = permission.scope;

        next();
    };
}

// Prevent employees on leave from modifying hospital records
function preventReadOnlyWrites(req, res, next) {
    if (
        req.user &&
        req.user.accessMode === 'READ_ONLY' &&
        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
    ) {
        return res.status(403).json({
            success: false,
            message: 'Your account is in read-only mode while you are on leave.'
        });
    }

    next();
}

module.exports = {
    requirePermission,
    preventReadOnlyWrites
};
