const mongoose = require('mongoose');
const { Schema } = mongoose;
const ref = (m) => ({ type: Schema.Types.ObjectId, ref: m });

const User = mongoose.model('User', new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['admin', 'doctor', 'nurse', 'pharmacist', 'receptionist'], default: 'receptionist' },
  phone: String,
  active: { type: Boolean, default: true },
}, { timestamps: true }));

const Doctor = mongoose.model('Doctor', new Schema({
  name: { type: String, required: true, trim: true },
  specialty: { type: String, required: true, trim: true }, // Cardiology, Neurology, Psychiatry, Orthopedics ...
  opdRoom: { type: String, trim: true },
  phone: String,
  fee: { type: Number, default: 0 },
  days: { type: [Boolean], default: [false, true, true, true, true, true, false] }, // Sun..Sat
  present: { type: Boolean, default: false }, // physically in hospital right now
  status: { type: String, enum: ['Available', 'In surgery', 'On leave'], default: 'Available' },
}, { timestamps: true }));

const Patient = mongoose.model('Patient', new Schema({
  name: { type: String, required: true, trim: true },
  age: Number,
  gender: { type: String, enum: ['M', 'F', 'O'], default: 'M' },
  phone: String,
  condition: String,
  doctor: ref('Doctor'),
  opd: String, // OPD department the patient was assigned to
  status: { type: String, enum: ['Outpatient', 'Admitted', 'Discharged'], default: 'Outpatient' },
  recovery: { type: String, enum: ['Improving', 'Stable', 'Worsening'], default: 'Stable' },
  bed: ref('Bed'),
  admittedAt: Date,
  dischargedAt: Date,
}, { timestamps: true }));

const Bed = mongoose.model('Bed', new Schema({
  type: { type: String, enum: ['ICU', 'General', 'Private'], required: true },
  number: { type: String, required: true },
  status: { type: String, enum: ['free', 'occupied', 'cleaning'], default: 'free' },
  patient: ref('Patient'),
}, { timestamps: true }).index({ type: 1, number: 1 }, { unique: true }));

const Appointment = mongoose.model('Appointment', new Schema({
  patient: { ...ref('Patient'), required: true },
  doctor: { ...ref('Doctor'), required: true },
  date: { type: String, required: true }, // YYYY-MM-DD
  time: { type: String, required: true }, // HH:mm
  opd: String,
  type: { type: String, default: 'Consultation' },
  status: { type: String, enum: ['Scheduled', 'Checked-in', 'Completed', 'Cancelled'], default: 'Scheduled' },
}, { timestamps: true }).index({ date: 1 }));

const Report = mongoose.model('Report', new Schema({
  patient: { ...ref('Patient'), required: true, index: true },
  title: { type: String, trim: true },
  mime: String,
  size: Number,
  data: { type: Buffer, select: false }, // stored in MongoDB so it survives free-tier hosts with no disk
  uploadedBy: String,
}, { timestamps: true }));

const RecoveryLog = mongoose.model('RecoveryLog', new Schema({
  patient: { ...ref('Patient'), required: true, index: true },
  status: { type: String, enum: ['Improving', 'Stable', 'Worsening'], required: true },
  note: String,
  by: String,
}, { timestamps: true }));

const Notification = mongoose.model('Notification', new Schema({
  patient: ref('Patient'),
  kind: { type: String, default: 'recovery' },
  message: String,
  recipients: [{ name: String, phone: String, sent: Boolean, error: String }],
}, { timestamps: true }));

const Nurse = mongoose.model('Nurse', new Schema({
  name: { type: String, required: true, trim: true },
  phone: String,
  ward: { type: String, default: 'General' },
  active: { type: Boolean, default: true },
}, { timestamps: true }));

const Shift = mongoose.model('Shift', new Schema({
  date: { type: String, required: true }, // YYYY-MM-DD
  shift: { type: String, enum: ['Morning', 'Evening', 'Night'], required: true },
  nurse: { ...ref('Nurse'), required: true },
  ward: String,
}, { timestamps: true }).index({ date: 1, shift: 1, nurse: 1 }, { unique: true }));

const Medicine = mongoose.model('Medicine', new Schema({
  name: { type: String, required: true, trim: true },
  category: { type: String, trim: true },
  quantity: { type: Number, default: 0, min: 0 },
  price: { type: Number, default: 0, min: 0 },
  expiry: { type: Date, required: true },
  minQty: { type: Number, default: 200 },
  maxQty: { type: Number, default: 500 },
}, { timestamps: true }));

module.exports = { User, Doctor, Patient, Bed, Appointment, Report, RecoveryLog, Notification, Nurse, Shift, Medicine };
