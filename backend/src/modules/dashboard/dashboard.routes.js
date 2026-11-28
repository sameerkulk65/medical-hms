const express = require('express');
const router = express.Router();

const prisma = require('../../config/database');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');

router.get(
    '/',
    authenticate,
    requirePasswordChangeCompleted,
    async (req, res, next) => {
        try {
            const now = new Date();
            const startOfDay = new Date(now);
            startOfDay.setHours(0, 0, 0, 0);

            const endOfDay = new Date(startOfDay);
            endOfDay.setDate(endOfDay.getDate() + 1);

            const [
                totalPatients,
                totalDoctors,
                totalNurses,
                todayAppointments,
                recentPatients
            ] = await Promise.all([
                prisma.patient.count({
                    where: { archivedAt: null }
                }),

                prisma.employee.count({
                    where: {
                        type: 'DOCTOR',
                        status: 'ACTIVE',
                        archivedAt: null
                    }
                }),

                prisma.employee.count({
                    where: {
                        type: 'NURSE',
                        status: 'ACTIVE',
                        archivedAt: null
                    }
                }),

                prisma.appointment.count({
                    where: {
                        scheduledStart: {
                            gte: startOfDay,
                            lt: endOfDay
                        }
                    }
                }),

                prisma.patient.findMany({
                    where: { archivedAt: null },
                    orderBy: { createdAt: 'desc' },
                    take: 5,
                    select: {
                        id: true,
                        uhid: true,
                        firstName: true,
                        lastName: true,
                        status: true,
                        createdAt: true
                    }
                })
            ]);

            res.json({
                success: true,
                data: {
                    totalPatients,
                    totalDoctors,
                    totalNurses,
                    todayAppointments,
                    recentPatients
                }
            });
        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;