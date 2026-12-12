// Express application. Loaded by server.js (and by tests). It does not read
// .env and does not start listening.
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const fs = require('fs');
const path = require('path');

const {
    getAllowedOrigins,
    getTrustProxy,
    getCookieOptions,
    publicRegistrationEnabled,
    isMailConfigured,
    databaseFingerprint
} = require('./config/env');

const frontendDist = path.resolve(process.env.FRONTEND_DIST || path.join(__dirname, '..', '..', 'frontend', 'frontend', 'dist'));
const frontendServed = String(process.env.SERVE_FRONTEND || '').toLowerCase() === 'true' && fs.existsSync(path.join(frontendDist, 'index.html'));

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
const auditRoutes = require('./modules/audit/audit.routes');
const emrRoutes = require('./modules/emr/emr.routes');
const criticalRoutes = require('./modules/critical/critical.routes');
const whatsappRoutes = require('./modules/whatsapp/whatsapp.routes');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', getTrustProxy());

// Security headers. The policy allows blob: images and frames because the
// document viewer previews files it fetched with the user's token, and it does
// not force http to https, so a plain-HTTP internal deployment still loads.
app.use(helmet({
    contentSecurityPolicy: {
        useDefaults: true,
        directives: {
            'img-src': ["'self'", 'data:', 'blob:'],
            'frame-src': ["'self'", 'blob:'],
            'upgrade-insecure-requests': null
        }
    }
}));

// CORS
app.use(cors({
    origin: getAllowedOrigins(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-File-Name']
}));

// Request logging. The query string is left out because it can contain
// patient search terms.
morgan.token('safe-url', req => (req.originalUrl || req.url).split('?')[0]);

if (process.env.NODE_ENV !== 'test') {
    app.use(morgan(':method :safe-url :status :response-time ms'));
}

// Parse incoming requests (save rawBody for Meta webhook HMAC signature verification)
app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(cookieParser());

// Disable caching for API responses
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

// General abuse protection for the whole API
app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000,
    // Many staff can share one public address (hospital network), so this is generous.
    // Sign-in, registration and password reset have their own much stricter limits.
    // API_RATE_LIMIT overrides it (requests per 15 minutes per address).
    limit: Number.parseInt(process.env.API_RATE_LIMIT, 10) > 0 ? Number.parseInt(process.env.API_RATE_LIMIT, 10) : 3000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many requests. Please slow down.'
    }
}));

// Health check. `modules` lists the route groups this running process has mounted,
// so a backend that was started before a module existed is easy to spot.
const MODULES = ['auth', 'patients', 'dashboard', 'staff', 'appointments', 'pharmacy', 'lab', 'billing', 'documents', 'admissions', 'insurance', 'audit', 'emr', 'critical', 'whatsapp'];
const startedAt = new Date().toISOString();

// The configuration part of the answer holds no secrets: booleans, the cookie
// mode, and a short tag of the database (host and name only) so that a deployed
// server and a local one can be compared. `?deep=1` also tests the database.
app.get('/api/health', async (req, res) => {
    const cookie = getCookieOptions();
    const body = {
        success: true,
        message: 'Medicare HMS V2 backend is running',
        modules: MODULES,
        startedAt,
        timestamp: new Date().toISOString(),
        environment: process.env.NODE_ENV || 'development',
        config: {
            databaseTag: databaseFingerprint(),
            corsConfigured: Boolean(process.env.CORS_ORIGINS),
            trustProxy: getTrustProxy(),
            cookie: { sameSite: cookie.sameSite, secure: cookie.secure },
            registrationEnabled: publicRegistrationEnabled(),
            passwordResetEmailConfigured: isMailConfigured(),
            servesFrontend: frontendServed
        }
    };

    if (req.query.deep === '1') {
        try {
            const prisma = require('./config/database');

            await Promise.race([
                prisma.$queryRaw`SELECT 1`,
                new Promise((resolve, reject) => setTimeout(() => reject(new Error('timeout')), 15000))
            ]);
            body.database = { reachable: true, engine: 'sqlite' };

            // Connection settings and protections (read-only). Skipped quietly if the client cannot run them.
            if (typeof prisma.$queryRawUnsafe === 'function') {
                try {
                    const { readConnectionSettings, settingsProblems } = require('./config/database.settings');
                    const { findMissingProtections, totalMissing } = require('./config/integrity');
                    const settings = await readConnectionSettings(prisma);
                    const missing = await findMissingProtections(prisma);

                    body.database.settings = settings;
                    body.database.settingsOk = settingsProblems(settings).length === 0;
                    body.database.protectionsMissing = totalMissing(missing);
                } catch {
                    body.database.settingsOk = null;
                }
            }
        } catch (error) {
            body.success = false;
            body.database = { reachable: false, reason: error.message === 'timeout' ? 'timed out' : (error.code || error.name) };

            return res.status(503).json(body);
        }
    }

    res.status(200).json(body);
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
app.use('/api/audit', auditRoutes);
app.use('/api/emr', emrRoutes);
app.use('/api/critical', criticalRoutes);
app.use('/api/whatsapp', whatsappRoutes);

// Unknown API routes
app.use('/api', notFoundHandler);

// Optional single-address deployment: with SERVE_FRONTEND=true the backend also
// serves the built React app (npm run build), so the page, the API and the
// refresh cookie share one address and no CORS or API URL setup is needed.
if (frontendServed) {
    app.use(express.static(frontendDist, {
        index: false,
        setHeaders: (res, file) => {
            res.set('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
        }
    }));

    app.get(/^\/(?!api(\/|$)).*/, (req, res) => {
        res.set('Cache-Control', 'no-cache');
        res.sendFile(path.join(frontendDist, 'index.html'));
    });
}

app.use(errorHandler);

module.exports = app;
