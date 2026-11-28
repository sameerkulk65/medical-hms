// Express application. Loaded by server.js (and by tests). It does not read
// .env and does not start listening.
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const {
    getAllowedOrigins,
    getTrustProxy
} = require('./config/env');

const {
    notFoundHandler,
    errorHandler
} = require('./middleware/error.middleware');

const authRoutes = require('./modules/auth/auth.routes');
const patientRoutes = require('./modules/patients/patient.routes');
const dashboardRoutes = require('./modules/dashboard/dashboard.routes');
const staffRoutes = require('./modules/staff/staff.routes');
const appointmentRoutes = require('./modules/appointments/appointment.routes');
const pharmacyRoutes = require('./modules/pharmacy/pharmacy.routes');
const labRoutes = require('./modules/lab/lab.routes');
const billingRoutes = require('./modules/billing/billing.routes');
const documentRoutes = require('./modules/documents/documents.routes');
const admissionRoutes = require('./modules/admissions/admissions.routes');
const insuranceRoutes = require('./modules/insurance/insurance.routes');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', getTrustProxy());

// Security headers
app.use(helmet());

// CORS
app.use(cors({
    origin: getAllowedOrigins(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Request logging. The query string is left out because it can contain
// patient search terms.
morgan.token('safe-url', req => (req.originalUrl || req.url).split('?')[0]);

if (process.env.NODE_ENV !== 'test') {
    app.use(morgan(':method :safe-url :status :response-time ms'));
}

// Parse incoming requests
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Disable caching for API responses
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

// General abuse protection for the whole API
app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many requests. Please slow down.'
    }
}));

// Health check. `modules` lists the route groups this running process has mounted,
// so a backend that was started before a module existed is easy to spot.
const MODULES = ['auth', 'patients', 'dashboard', 'staff', 'appointments', 'pharmacy', 'lab', 'billing', 'documents', 'admissions', 'insurance'];
const startedAt = new Date().toISOString();

app.get('/api/health', (req, res) => {
    res.status(200).json({
        success: true,
        message: 'Medicare HMS V2 backend is running',
        modules: MODULES,
        startedAt,
        timestamp: new Date().toISOString()
    });
});

// Application routes
app.use('/api/auth', authRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/pharmacy', pharmacyRoutes);
app.use('/api/lab', labRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/admissions', admissionRoutes);
app.use('/api/insurance', insuranceRoutes);

// Unknown API routes and errors
app.use('/api', notFoundHandler);
app.use(errorHandler);

module.exports = app;
