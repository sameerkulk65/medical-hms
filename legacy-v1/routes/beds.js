const router = require('express').Router();
const { Bed } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap } = require('../services/util');

router.get('/', wrap(async (req, res) => {
  const beds = await Bed.find().populate('patient', 'name age status recovery').sort('type number');
  const summary = {};
  for (const t of ['ICU', 'General', 'Private']) {
    const b = beds.filter((x) => x.type === t);
    summary[t] = { total: b.length, occupied: b.filter((x) => x.status === 'occupied').length, free: b.filter((x) => x.status === 'free').length, cleaning: b.filter((x) => x.status === 'cleaning').length };
  }
  res.json({ beds, summary });
}));
// Add many beds at once: {type, count, prefix}
router.post('/', allow('receptionist'), wrap(async (req, res) => {
  const { type, count = 1, prefix = type[0] } = req.body;
  const n = Math.min(Number(count) || 1, 100);
  const existing = await Bed.countDocuments({ type });
  const docs = Array.from({ length: n }, (_, i) => ({ type, number: `${prefix}-${String(existing + i + 1).padStart(2, '0')}` }));
  res.status(201).json(await Bed.insertMany(docs));
}));
router.patch('/:id', allow('receptionist', 'nurse'), wrap(async (req, res) => {
  const b = await Bed.findById(req.params.id);
  if (b.status === 'occupied') return res.status(400).json({ error: 'Discharge the patient to free this bed' });
  b.status = req.body.status === 'cleaning' ? 'cleaning' : 'free';
  await b.save(); res.json(b);
}));
router.delete('/:id', allow(), wrap(async (req, res) => {
  const b = await Bed.findById(req.params.id);
  if (b?.status === 'occupied') return res.status(400).json({ error: 'Bed is occupied' });
  await b?.deleteOne(); res.json({ ok: true });
}));
module.exports = router;
