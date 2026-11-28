// Usage: npm run seed            -> creates admin + sample data (only if DB is empty)
//        npm run seed -- --admin -> creates only the admin user (for real use)
//        npm run seed -- --reset -> wipes everything first (DANGER)
require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../models');
const { ymd, addDays } = require('../services/util');

const adminOnly = process.argv.includes('--admin');
const reset = process.argv.includes('--reset');
const day = (n, h = 10) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(h, 0, 0, 0); return d; };
const phone = (i) => `9${String(800000000 + i * 7919).slice(0, 9)}`; // fake numbers

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  if (reset) await Promise.all(Object.values(M).map((m) => m.deleteMany({})));

  const email = (process.env.ADMIN_EMAIL || 'admin@hospital.local').toLowerCase();
  if (!(await M.User.findOne({ email }))) {
    await M.User.create({ name: 'Administrator', email, role: 'admin', passwordHash: await bcrypt.hash(process.env.ADMIN_PASSWORD || 'ChangeMe@123', 10) });
    console.log('Admin created:', email);
  }
  if (adminOnly || (await M.Doctor.countDocuments())) { console.log(adminOnly ? 'Admin only.' : 'Data already present, skipping sample data (use --reset to wipe).'); return process.exit(0); }

  const specs = [['Cardiology', 'C-204'], ['Neurology', 'N-305'], ['Psychiatry', 'PS-101'], ['Orthopedics', 'O-110'], ['Pediatrics', 'P-021'], ['Gynecology', 'G-118'], ['Dermatology', 'D-009'], ['General Medicine', 'M-014'], ['ENT', 'E-040']];
  const names = ['Anita Deshmukh', 'Imran Qureshi', 'Kiran Bhat', 'Rohan Mehta', 'Priya Nair', 'Sneha Kulkarni', 'Meera Iyer', 'Arjun Rao', 'Suresh Patil', 'Vikram Singh', 'Deepa Hegde', 'Nikhil Joshi'];
  const doctors = await M.Doctor.insertMany(names.map((n, i) => ({ name: 'Dr. ' + n, specialty: specs[i % specs.length][0], opdRoom: specs[i % specs.length][1], phone: phone(i), fee: 500 + (i % 5) * 150, present: i % 4 !== 3, days: [false, true, true, true, true, true, i % 2 === 0] })));

  const mk = (type, n, p) => Array.from({ length: n }, (_, i) => ({ type, number: `${p}-${String(i + 1).padStart(2, '0')}` }));
  const beds = await M.Bed.insertMany([...mk('ICU', 10, 'I'), ...mk('General', 30, 'G'), ...mk('Private', 12, 'P')]);

  const pn = ['Ramesh Kulkarni', 'Sunita Patil', 'Aarav Sharma', 'Farida Shaikh', 'Manoj Deshpande', 'Kavita Joshi', 'Sandeep Yadav', 'Lakshmi Narayan', 'Bhimappa Hosamani', 'Shobha Gouda', 'Irfan Mulla', 'Rekha Naik', 'Prakash Kamat', 'Anjali Desai', 'Santosh Kore', 'Fatima Begum'];
  const cond = ['Chest pain', 'Prenatal care', 'Viral fever', 'Migraine', 'Knee replacement recovery', 'Skin allergy', 'Fracture', 'Pneumonia', 'Diabetes review', 'Seizure', 'Anxiety', 'Back pain', 'Cardiac review', 'Typhoid', 'Dengue', 'Asthma'];
  const rec = ['Worsening', 'Stable', 'Improving'];
  let free = { ICU: beds.filter((b) => b.type === 'ICU'), General: beds.filter((b) => b.type === 'General'), Private: beds.filter((b) => b.type === 'Private') };
  for (let i = 0; i < pn.length; i++) {
    const doc = doctors[i % doctors.length];
    const admitted = i < 11, discharged = i >= 11 && i < 14;
    const p = new M.Patient({ name: pn[i], age: 8 + ((i * 11) % 70), gender: i % 2 ? 'F' : 'M', phone: phone(40 + i), condition: cond[i], doctor: doc._id, opd: doc.specialty, status: 'Outpatient', recovery: rec[i % 3] });
    if (admitted) {
      const t = i < 3 ? 'ICU' : i < 8 ? 'General' : 'Private';
      const bed = free[t].shift(); bed.status = 'occupied'; bed.patient = p._id; await bed.save();
      Object.assign(p, { status: 'Admitted', bed: bed._id, admittedAt: day(i % 6) });
    } else if (discharged) Object.assign(p, { status: 'Discharged', admittedAt: day(6), dischargedAt: day(i - 11) });
    await p.save();
  }
  // extra history so the weekly chart has shape
  for (let d = 0; d < 7; d++) for (let k = 0; k < (d % 3) + 1; k++) await M.Patient.create({ name: `Past Patient ${d}-${k}`, status: 'Discharged', admittedAt: day(d + 2), dischargedAt: day(d), doctor: doctors[k]._id, opd: doctors[k].specialty });

  const pts = await M.Patient.find({ status: { $ne: 'Discharged' }, name: { $not: /^Past/ } });
  const today = ymd();
  await M.Appointment.insertMany(pts.slice(0, 8).map((p, i) => ({ patient: p._id, doctor: doctors[i % doctors.length]._id, date: today, time: `${9 + i}:00`.padStart(5, '0'), opd: doctors[i % doctors.length].specialty, status: i < 2 ? 'Completed' : 'Scheduled' })));

  const nn = ['Asha Kamble', 'Bhavana Rao', 'Chitra Nayak', 'Deepika Shetty', 'Ellen Fernandes', 'Farzana Khan', 'Geeta Madar', 'Hema Pujari', 'Indira Savadi', 'Jyoti Hiremath', 'Kavya Patil', 'Latha Gowda', 'Mala Desai', 'Nandini Kulkarni', 'Pooja Sawant', 'Rukmini Bai', 'Savita More', 'Tara Menon'];
  const nurses = await M.Nurse.insertMany(nn.map((n, i) => ({ name: n, phone: phone(80 + i), ward: ['ICU', 'General', 'Private'][i % 3] })));
  await M.User.create([{ name: 'Dr. Anita Deshmukh', email: 'doctor@hospital.local', role: 'doctor', phone: phone(0), passwordHash: await bcrypt.hash('Demo@12345', 10) }, { name: 'Pharmacist', email: 'pharmacy@hospital.local', role: 'pharmacist', passwordHash: await bcrypt.hash('Demo@12345', 10) }]);

  const SH = ['Morning', 'Evening', 'Night'];
  for (let d = 0; d < 3; d++) {
    const n = 12 + d, off = d * 5;
    await M.Shift.insertMany(Array.from({ length: n }, (_, k) => ({ date: addDays(today, d - 1 + 1), shift: SH[Math.floor(k * 3 / n)], nurse: nurses[(off + k) % nurses.length]._id, ward: nurses[(off + k) % nurses.length].ward })));
  }
  await M.Shift.insertMany(Array.from({ length: 12 }, (_, k) => ({ date: addDays(today, -1), shift: SH[Math.floor(k * 3 / 12)], nurse: nurses[(k + 3) % nurses.length]._id })));

  const exp = (m) => { const d = new Date(); d.setMonth(d.getMonth() + m); return d; };
  const meds = [['Paracetamol 500 mg', 'Analgesic', 820, 2, 14], ['Amoxicillin 250 mg', 'Antibiotic', 140, 9, 9], ['Metformin 500 mg', 'Antidiabetic', 410, 3, 20], ['Atorvastatin 20 mg', 'Cardiac', 95, 7, 15], ['Salbutamol inhaler', 'Respiratory', 38, 118, 6], ['Insulin glargine 3 ml', 'Antidiabetic', 264, 640, 1], ['Ondansetron 4 mg', 'Antiemetic', 560, 6, 22], ['Normal saline 500 ml', 'IV fluid', 180, 38, 28], ['Ceftriaxone 1 g', 'Antibiotic', 310, 42, 12], ['Aspirin 75 mg', 'Cardiac', 700, 1, 18], ['Pantoprazole 40 mg', 'Gastro', 505, 5, 11], ['Diclofenac 50 mg', 'Analgesic', 230, 3, -1], ['Cetirizine 10 mg', 'Antihistamine', 90, 2, 2]];
  await M.Medicine.insertMany(meds.map(([name, category, quantity, price, m]) => ({ name, category, quantity, price, expiry: exp(m) })));
  console.log('Sample data created.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
