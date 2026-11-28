const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { User } = require('../models');
const { sign, auth, allow } = require('../middleware/auth');
const { wrap } = require('../services/util');

router.post('/login', wrap(async (req, res) => {
  const { email = '', password = '' } = req.body;
  const u = await User.findOne({ email: String(email).toLowerCase().trim() });
  if (!u || !u.active || !(await bcrypt.compare(String(password), u.passwordHash)))
    return res.status(401).json({ error: 'Wrong email or password' });
  res.json({ token: sign(u), user: { id: u._id, name: u.name, role: u.role } });
}));
router.get('/me', auth, (req, res) => res.json({ user: { id: req.user._id, name: req.user.name, role: req.user.role } }));

router.get('/users', auth, allow(), wrap(async (req, res) => res.json(await User.find().select('-passwordHash').sort('name'))));
router.post('/users', auth, allow(), wrap(async (req, res) => {
  const { name, email, password, role, phone } = req.body;
  if (!name || !email || !password || password.length < 8) return res.status(400).json({ error: 'Name, email and a password of 8+ characters are required' });
  const u = await User.create({ name, email, role, phone, passwordHash: await bcrypt.hash(password, 10) });
  res.status(201).json({ id: u._id });
}));
module.exports = router;
