const router = require('express').Router();
const { Medicine } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap } = require('../services/util');

const SOON_DAYS = 60;
const decorate = (m) => {
  const o = m.toObject ? m.toObject() : m;
  const days = Math.ceil((new Date(o.expiry) - new Date()) / 864e5);
  return { ...o, level: o.quantity < o.minQty ? 'low' : o.quantity >= o.maxQty ? 'high' : 'mid', daysToExpiry: days, expiryState: days < 0 ? 'expired' : days <= SOON_DAYS ? 'soon' : 'ok' };
};
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

router.get('/', wrap(async (req, res) => {
  const f = {};
  if (req.query.q) f.$or = [{ name: new RegExp(esc(req.query.q), 'i') }, { category: new RegExp(esc(req.query.q), 'i') }];
  let list = (await Medicine.find(f).sort('name')).map(decorate);
  const all = req.query.q ? (await Medicine.find()).map(decorate) : list;
  const summary = { total: all.length, low: all.filter((m) => m.level === 'low').length, expiring: all.filter((m) => m.expiryState === 'soon').length, expired: all.filter((m) => m.expiryState === 'expired').length, value: all.reduce((a, m) => a + m.quantity * m.price, 0) };
  if (req.query.filter === 'low') list = list.filter((m) => m.level === 'low');
  if (req.query.filter === 'expiring') list = list.filter((m) => m.expiryState !== 'ok');
  res.json({ medicines: list, summary });
}));
router.post('/', allow('pharmacist'), wrap(async (req, res) => res.status(201).json(decorate(await Medicine.create(req.body)))));
router.patch('/:id', allow('pharmacist'), wrap(async (req, res) => {
  const ok = ['name', 'category', 'quantity', 'price', 'expiry', 'minQty', 'maxQty'];
  res.json(decorate(await Medicine.findByIdAndUpdate(req.params.id, Object.fromEntries(Object.entries(req.body).filter(([k]) => ok.includes(k))), { new: true, runValidators: true })));
}));
router.post('/:id/restock', allow('pharmacist'), wrap(async (req, res) => {
  const qty = Math.max(1, Math.min(100000, parseInt(req.body.qty, 10) || 0));
  res.json(decorate(await Medicine.findByIdAndUpdate(req.params.id, { $inc: { quantity: qty } }, { new: true })));
}));
router.delete('/:id', allow('pharmacist'), wrap(async (req, res) => { await Medicine.findByIdAndDelete(req.params.id); res.json({ ok: true }); }));
module.exports = router;
