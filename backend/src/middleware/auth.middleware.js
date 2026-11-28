const jwt = require('jsonwebtoken');
const prisma = require('../config/database');

async function authenticate(req, res, next) {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required.'
            });
        }

        const token = authHeader.split(' ')[1];

        const decoded = jwt.verify(
            token,
            process.env.JWT_ACCESS_SECRET,
            {
                algorithms: ['HS256'],
                issuer: 'medicare-hms-v2',
                audience: 'medicare-hms-client'
            }
        );

        if (typeof decoded.sub !== 'string') {
            return res.status(401).json({
                success: false,
                message: 'Invalid or expired access token.'
            });
        }

        const user = await prisma.userAccount.findUnique({
            where: { id: decoded.sub },
            include: {
                role: {
                    include: {
                        permissions: {
                            include: {
                                permission: true
                            }
                        }
                    }
                },
                employee: true
            }
        });

        if (!user || !user.isActive) {
            return res.status(401).json({
                success: false,
                message: 'Account is inactive or unavailable.'
            });
        }

        if (user.tokenVersion !== decoded.tokenVersion) {
            return res.status(401).json({
                success: false,
                message: 'Session expired. Please log in again.'
            });
        }

        const employeeStatus = user.employee
            ? user.employee.status
            : 'ACTIVE';

        if (!['ACTIVE', 'ON_LEAVE'].includes(employeeStatus)) {
            return res.status(403).json({
                success: false,
                message: 'Your employment status does not permit access.'
            });
        }

        req.user = {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            role: user.role.key,
            employeeId: user.employeeId,
            employeeStatus,
            accessMode: employeeStatus === 'ON_LEAVE'
                ? 'READ_ONLY'
                : 'NORMAL',
            mustChangePassword: user.mustChangePassword,
            permissions: user.role.permissions.map(item => ({
                key: item.permission.key,
                scope: item.scope
            }))
        };

        next();

    } catch (error) {
        if (
            error.name === 'JsonWebTokenError' ||
            error.name === 'TokenExpiredError'
        ) {
            return res.status(401).json({
                success: false,
                message: 'Invalid or expired access token.'
            });
        }

        console.error('Authentication error:', error);

        return res.status(500).json({
            success: false,
            message: 'Authentication failed.'
        });
    }
}

module.exports = {
    authenticate
};