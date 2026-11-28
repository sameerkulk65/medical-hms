const router = require('express').Router();
const { Report } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap } = require('../services/util');

router.get('/:id/file', wrap(async (req, res) => {
  const r = await Report.findById(req.params.id).select('+data');
  if (!r) return res.sendStatus(404);
  res.set({ 'Content-Type': r.mime, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' }).send(r.data);
}));
router.delete('/:id', allow('doctor', 'receptionist'), wrap(async (req, res) => { await Report.findByIdAndDelete(req.params.id); res.json({ ok: true }); }));
module.exports = router;
