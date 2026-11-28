const router = require('express').Router();
const multer = require('multer');
const { Patient, Bed, Doctor, Report, RecoveryLog, Notification } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap } = require('../services/util');
const { alertWorsening, logInfo } = require('../services/notify');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, f, cb) => cb(/^image\/(png|jpe?g|webp)$|^application\/pdf$/.test(f.mimetype) ? null : new Error('Only PNG, JPG, WEBP or PDF files'), true),
});
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function assignBed(patient, bedId) {
  const bed = await Bed.findOneAndUpdate({ _id: bedId, status: 'free' }, { status: 'occupied', patient: patient._id }, { new: true });
  if (!bed) throw Object.assign(new Error('That bed is not free'), { status: 400 });
  patient.bed = bed._id; patient.status = 'Admitted'; patient.admittedAt = patient.admittedAt || new Date(); patient.dischargedAt = undefined;
  await patient.save();
}

router.get('/', wrap(async (req, res) => {
  const f = {};
  if (req.query.status) f.status = req.query.status;
  if (req.query.q) f.$or = [{ name: new RegExp(esc(req.query.q), 'i') }, { phone: new RegExp(esc(req.query.q)) }];
  res.json(await Patient.find(f).populate('doctor', 'name specialty').populate('bed', 'type number').sort('-createdAt').limit(300));
}));

router.post('/', allow('receptionist', 'nurse'), wrap(async (req, res) => {
  const { bedId, ...body } = req.body;
  if (body.doctor) { const d = await Doctor.findById(body.doctor); if (d && !body.opd) body.opd = d.specialty; }
  body.status = bedId ? 'Admitted' : (body.status === 'Admitted' ? 'Outpatient' : body.status);
  const p = await Patient.create({ ...body, status: 'Outpatient' });
  if (bedId) await assignBed(p, bedId);
  res.status(201).json(p);
}));

router.get('/:id', wrap(async (req, res) => {
  const p = await Patient.findById(req.params.id).populate('doctor', 'name specialty phone').populate('bed', 'type number');
  if (!p) return res.status(404).json({ error: 'Patient not found' });
  const [reports, logs] = await Promise.all([
    Report.find({ patient: p._id }).sort('-createdAt'), // data is select:false, so only metadata comes back
    RecoveryLog.find({ patient: p._id }).sort('-createdAt').limit(20),
  ]);
  res.json({ patient: p, reports, logs });
}));

router.patch('/:id', allow('receptionist', 'doctor', 'nurse'), wrap(async (req, res) => {
  const ok = ['name', 'age', 'gender', 'phone', 'condition', 'doctor', 'opd'];
  const patch = Object.fromEntries(Object.entries(req.body).filter(([k]) => ok.includes(k)));
  res.json(await Patient.findByIdAndUpdate(req.params.id, patch, { new: true, runValidators: true }));
}));

router.post('/:id/admit', allow('receptionist', 'doctor', 'nurse'), wrap(async (req, res) => {
  const p = await Patient.findById(req.params.id);
  if (p.bed) await Bed.findByIdAndUpdate(p.bed, { status: 'free', $unset: { patient: 1 } });
  await assignBed(p, req.body.bedId);
  res.json(p);
}));

router.post('/:id/discharge', allow('receptionist', 'doctor'), wrap(async (req, res) => {
  const p = await Patient.findById(req.params.id);
  if (p.bed) await Bed.findByIdAndUpdate(p.bed, { status: 'cleaning', $unset: { patient: 1 } });
  p.status = 'Discharged'; p.dischargedAt = new Date(); p.bed = undefined;
  await p.save(); res.json(p);
}));

// Recovery update. "Worsening" sends an SMS to the doctor, on-duty nurses and staff.
router.post('/:id/recovery', allow('doctor', 'nurse'), wrap(async (req, res) => {
  const { status, note } = req.body;
  if (!['Improving', 'Stable', 'Worsening'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const p = await Patient.findById(req.params.id).populate('doctor');
  p.recovery = status; await p.save();
  await RecoveryLog.create({ patient: p._id, status, note, by: req.user.name });
  let sms = [];
  if (status === 'Worsening') sms = await alertWorsening(p, p.doctor, note, req.user.name);
  else await logInfo(p, status, note, req.user.name);
  res.json({ patient: p, smsSent: sms.filter((s) => s.sent).length, smsTotal: sms.length });
}));

router.post('/:id/reports', allow('receptionist', 'doctor', 'nurse'), (req, res, next) =>
  upload.single('image')(req, res, (err) => (err ? res.status(400).json({ error: err.message }) : next())),
  wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Choose a file to upload' });
    const r = await Report.create({ patient: req.params.id, title: (req.body.title || req.file.originalname).slice(0, 120), mime: req.file.mimetype, size: req.file.size, data: req.file.buffer, uploadedBy: req.user.name });
    res.status(201).json({ _id: r._id, title: r.title });
  }));

module.exports = router;
