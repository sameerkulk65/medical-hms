const { Notification, Shift, User } = require('../models');
const { sendMany } = require('./sms');
const { shiftNow } = require('./util');

// Alert doctor in charge + nurses on duty now + admins/doctors with a phone number.
async function alertWorsening(patient, doctor, note, by) {
  const { cur } = shiftNow();
  const shifts = await Shift.find(cur).populate('nurse');
  const staff = await User.find({ active: true, role: { $in: ['admin', 'doctor'] }, phone: { $exists: true, $ne: '' } });
  const recipients = [
    doctor && { name: doctor.name, phone: doctor.phone },
    ...shifts.map((s) => s.nurse && { name: s.nurse.name, phone: s.nurse.phone }),
    ...staff.map((u) => ({ name: u.name, phone: u.phone })),
  ].filter(Boolean);
  const text = `ALERT: ${patient.name} (${patient.age || '?'}y) is getting WEAKER${note ? ': ' + note : ''}. Please review now.`;
  const results = await sendMany(recipients, text);
  await Notification.create({ patient: patient._id, kind: 'worsening', message: text + (by ? ` [by ${by}]` : ''), recipients: results });
  return results;
}
async function logInfo(patient, status, note, by) {
  await Notification.create({ patient: patient._id, kind: 'recovery', message: `${patient.name} is ${status.toLowerCase()}${note ? ': ' + note : ''}${by ? ` [by ${by}]` : ''}`, recipients: [] });
}
module.exports = { alertWorsening, logInfo };
