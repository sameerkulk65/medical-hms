require('dotenv').config();
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { auth } = require('./middleware/auth');

for (const k of ['MONGODB_URI', 'JWT_SECRET']) if (!process.env[k]) { console.error(`Missing env var ${k}. Copy .env.example to .env`); process.exit(1); }
if (process.env.JWT_SECRET.length < 16) { console.error('JWT_SECRET must be at least 16 characters'); process.exit(1); }

const app = express();
app.set('trust proxy', 1); // behind Render / Railway proxy
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  fontSrc: ['https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"], objectSrc: ["'self'"], frameSrc: ["'self'"],
} } }));
app.use(compression());
app.use(express.json({ limit: '200kb' }));

app.get('/healthz', (req, res) => res.json({ ok: mongoose.connection.readyState === 1 }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/reports', auth, require('./routes/reports'));
app.use('/api/dashboard', auth, require('./routes/dashboard'));
app.use('/api/patients', auth, require('./routes/patients'));
app.use('/api/doctors', auth, require('./routes/doctors'));
app.use('/api/appointments', auth, require('./routes/appointments'));
app.use('/api/beds', auth, require('./routes/beds'));
app.use('/api/nurses', auth, require('./routes/nurses'));
app.use('/api/pharmacy', auth, require('./routes/pharmacy'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => { // eslint-disable-line
  if (err.name === 'ValidationError') return res.status(400).json({ error: Object.values(err.errors).map((e) => e.message).join(', ') });
  if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id or value' });
  console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
});

const port = process.env.PORT || 3000;
mongoose.connect(process.env.MONGODB_URI).then(() => {
  console.log('MongoDB connected');
  app.listen(port, () => console.log(`Hospital app running on port ${port}`));
}).catch((e) => { console.error('MongoDB connection failed:', e.message); process.exit(1); });
