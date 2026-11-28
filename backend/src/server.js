require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');

const authRoutes = require('./modules/auth/auth.routes');
const patientRoutes = require('./modules/patients/patient.routes');
const dashboardRoutes = require('./modules/dashboard/dashboard.routes');
const staffRoutes = require('./modules/staff/staff.routes');
const appointmentRoutes = require('./modules/appointments/appointment.routes');

const app = express();

const PORT = process.env.PORT || 5000;

// CORS configuration
app.use(cors({
    origin: [
        'http://localhost:5173',
        'http://localhost:5174',
        'https://q9h0zz36-5173.inc1.devtunnels.ms',
        'https://q9h0zz36-5174.inc1.devtunnels.ms'
    ],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Security middleware
app.use(helmet());

// Request logging
app.use(morgan('dev'));

// Parse incoming requests
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Disable caching for API responses
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

// Health check
app.get('/api/health', (req, res) => {
    res.status(200).json({
        success: true,
        message: 'Medicare HMS V2 backend is running',
        timestamp: new Date().toISOString()
    });
});

// Application routes
app.use('/api/auth', authRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/appointments', appointmentRoutes);


// Unknown API routes
app.use('/api', (req, res) => {
    res.status(404).json({
        success: false,
        message: 'API endpoint not found.'
    });
});

// Global error handler
app.use((err, req, res, next) => {
    console.error('Server error:', err);

    res.status(err.status || 500).json({
        success: false,
        message: err.status && err.status < 500
            ? err.message
            : 'Internal server error.'
    });
});

// Start server
app.listen(PORT, () => {
    console.log(
        `Medicare HMS V2 server running on http://localhost:${PORT}`
    );
});
