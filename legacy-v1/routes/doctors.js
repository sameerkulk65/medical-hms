const router = require('express').Router();
const { Doctor } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap } = require('../services/util');

router.get('/', wrap(async (req, res) => {
  const f = {};
  if (req.query.present === '1') f.present = true;
  if (req.query.specialty) f.specialty = req.query.specialty;
  res.json(await Doctor.find(f).sort('specialty name'));
}));
router.post('/', allow(), wrap(async (req, res) => res.status(201).json(await Doctor.create(req.body))));
router.patch('/:id', allow('doctor', 'receptionist'), wrap(async (req, res) => {
  const allowed = ['name', 'specialty', 'opdRoom', 'phone', 'fee', 'days', 'present', 'status'];
  const patch = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
  res.json(await Doctor.findByIdAndUpdate(req.params.id, patch, { new: true, runValidators: true }));
}));
router.delete('/:id', allow(), wrap(async (req, res) => { await Doctor.findByIdAndDelete(req.params.id); res.json({ ok: true }); }));
module.exports = router;
