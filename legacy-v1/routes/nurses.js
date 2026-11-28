const router = require('express').Router();
const { Nurse, Shift } = require('../models');
const { allow } = require('../middleware/auth');
const { wrap, ymd, addDays, shiftNow, SHIFTS } = require('../services/util');

router.get('/', wrap(async (req, res) => res.json(await Nurse.find({ active: true }).sort('name'))));
router.post('/', allow(), wrap(async (req, res) => res.status(201).json(await Nurse.create(req.body))));
router.delete('/:id', allow(), wrap(async (req, res) => { await Nurse.findByIdAndUpdate(req.params.id, { active: false }); res.json({ ok: true }); }));

// Roster for a date, plus who is on duty now and who is next.
router.get('/roster', wrap(async (req, res) => {
  const date = req.query.date || ymd();
  const rows = await Shift.find({ date }).populate('nurse', 'name phone ward');
  const shifts = {};
  for (const [s, hours] of SHIFTS) shifts[s] = { hours, nurses: rows.filter((r) => r.shift === s).map((r) => ({ shiftId: r._id, ...r.nurse.toObject() })) };
  const { cur, next } = shiftNow();
  const pick = async (k) => (await Shift.find(k).populate('nurse', 'name phone ward')).map((r) => r.nurse);
  res.json({ date, shifts, total: rows.length, now: { ...cur, hours: SHIFTS.find((s) => s[0] === cur.shift)[1], nurses: await pick(cur) }, next: { ...next, hours: SHIFTS.find((s) => s[0] === next.shift)[1], nurses: await pick(next) } });
}));

router.post('/roster', allow('nurse'), wrap(async (req, res) => {
  const { date, shift, nurse } = req.body;
  try { res.status(201).json(await Shift.create({ date, shift, nurse })); }
  catch (e) { res.status(e.code === 11000 ? 409 : 400).json({ error: e.code === 11000 ? 'Nurse already in this shift' : e.message }); }
}));
router.delete('/roster/:id', allow('nurse'), wrap(async (req, res) => { await Shift.findByIdAndDelete(req.params.id); res.json({ ok: true }); }));

// Auto-schedule 10-15 nurses per day, split evenly across Morning/Evening/Night, rotating who works each day.
router.post('/roster/generate', allow('nurse'), wrap(async (req, res) => {
  const start = req.body.date || ymd();
  const perDay = Math.min(15, Math.max(10, Number(req.body.count) || 12));
  const days = Math.min(7, Math.max(1, Number(req.body.days) || 1));
  const nurses = await Nurse.find({ active: true }).sort('name');
  if (nurses.length < 3) return res.status(400).json({ error: 'Add at least 3 nurses first' });
  const n = Math.min(perDay, nurses.length);
  let made = 0;
  for (let i = 0; i < days; i++) {
    const date = addDays(start, i);
    const offset = Math.floor(new Date(date + 'T00:00:00Z') / 864e5) * 5 % nurses.length;
    const todays = Array.from({ length: n }, (_, k) => nurses[(offset + k) % nurses.length]);
    await Shift.deleteMany({ date });
    const docs = todays.map((nu, k) => ({ date, shift: SHIFTS[Math.floor(k * 3 / n)][0], nurse: nu._id, ward: nu.ward }));
    await Shift.insertMany(docs); made += docs.length;
  }
  res.json({ ok: true, scheduled: made, days, perDay: n });
}));
module.exports = router;
