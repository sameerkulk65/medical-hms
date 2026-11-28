const router = require('express').Router();
const { Bed, Doctor, Patient, Appointment, Medicine, Notification } = require('../models');
const { wrap, ymd, addDays } = require('../services/util');

router.get('/', wrap(async (req, res) => {
  const today = ymd();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const since = new Date(days[0] + 'T00:00:00+05:30');

  const [beds, doctors, appts, recent, meds, alerts, totalPatients, admittedNow] = await Promise.all([
    Bed.find(),
    Doctor.find(),
    Appointment.find({ date: today, status: { $ne: 'Cancelled' } }).populate('patient', 'name').populate('doctor', 'name specialty'),
    Patient.find({ $or: [{ admittedAt: { $gte: since } }, { dischargedAt: { $gte: since } }] }).select('admittedAt dischargedAt'),
    Medicine.find().select('quantity minQty expiry'),
    Notification.find().sort('-createdAt').limit(6).populate('patient', 'name'),
    Patient.countDocuments(),
    Patient.countDocuments({ status: 'Admitted' }),
  ]);

  const bedStats = {};
  for (const t of ['ICU', 'General', 'Private']) {
    const b = beds.filter((x) => x.type === t);
    bedStats[t] = { total: b.length, occupied: b.filter((x) => x.status === 'occupied').length, free: b.filter((x) => x.status === 'free').length };
  }
  const bedTotal = { total: beds.length, occupied: beds.filter((b) => b.status === 'occupied').length, free: beds.filter((b) => b.status === 'free').length };

  const specialties = {};
  for (const d of doctors) {
    const s = (specialties[d.specialty] ||= { specialty: d.specialty, total: 0, present: 0, doctors: [], opdToday: 0 });
    s.total++; if (d.present) { s.present++; s.doctors.push({ name: d.name, opdRoom: d.opdRoom, status: d.status }); }
  }
  for (const a of appts) if (a.doctor && specialties[a.doctor.specialty]) specialties[a.doctor.specialty].opdToday++;

  const dayKey = (d) => ymd(d);
  const flow = days.map((date) => ({
    date,
    admitted: recent.filter((p) => p.admittedAt && dayKey(p.admittedAt) === date).length,
    discharged: recent.filter((p) => p.dischargedAt && dayKey(p.dischargedAt) === date).length,
  }));
  const wAdm = flow.reduce((a, f) => a + f.admitted, 0), wDis = flow.reduce((a, f) => a + f.discharged, 0);

  const now = Date.now();
  res.json({
    today,
    beds: { ...bedTotal, byType: bedStats },
    doctors: { total: doctors.length, present: doctors.filter((d) => d.present).length, bySpecialty: Object.values(specialties).sort((a, b) => a.specialty.localeCompare(b.specialty)) },
    opd: { appointmentsToday: appts.length, list: appts.map((a) => ({ patient: a.patient?.name, doctor: a.doctor?.name, opd: a.doctor?.specialty, time: a.time, status: a.status })).sort((a, b) => a.time.localeCompare(b.time)) },
    flow, week: { admitted: wAdm, discharged: wDis, ratio: wDis ? +(wAdm / wDis).toFixed(2) : null },
    patients: { total: totalPatients, admittedNow, worsening: await Patient.countDocuments({ status: 'Admitted', recovery: 'Worsening' }) },
    pharmacy: { low: meds.filter((m) => m.quantity < m.minQty).length, expiringSoon: meds.filter((m) => { const d = (m.expiry - now) / 864e5; return d >= 0 && d <= 60; }).length, expired: meds.filter((m) => m.expiry < now).length },
    alerts: alerts.map((a) => ({ kind: a.kind, message: a.message, at: a.createdAt, sms: a.recipients.filter((r) => r.sent).length })),
  });
}));
module.exports = router;
