const router = require('express').Router();
const { Appointment, Doctor, Patient } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap } = require('../services/util');

router.get('/', wrap(async (req, res) => {
  const f = {};
  if (req.query.date) f.date = req.query.date;
  if (req.query.status) f.status = req.query.status;
  res.json(await Appointment.find(f).populate('patient', 'name phone').populate('doctor', 'name specialty opdRoom').sort('date time').limit(300));
}));
router.post('/', allow('receptionist', 'nurse'), wrap(async (req, res) => {
  const { patient, doctor, date, time, type } = req.body;
  const d = await Doctor.findById(doctor);
  if (!d) return res.status(400).json({ error: 'Choose a doctor' });
  const clash = await Appointment.findOne({ doctor, date, time, status: { $ne: 'Cancelled' } });
  if (clash) return res.status(409).json({ error: 'That doctor already has a booking at this time' });
  const a = await Appointment.create({ patient, doctor, date, time, type, opd: d.specialty });
  await Patient.findByIdAndUpdate(patient, { opd: d.specialty, doctor });
  res.status(201).json(a);
}));
router.patch('/:id', allow('receptionist', 'nurse', 'doctor'), wrap(async (req, res) => {
  if (!['Scheduled', 'Checked-in', 'Completed', 'Cancelled'].includes(req.body.status)) return res.status(400).json({ error: 'Invalid status' });
  res.json(await Appointment.findByIdAndUpdate(req.params.id, { status: req.body.status }, { new: true }));
}));
module.exports = router;
