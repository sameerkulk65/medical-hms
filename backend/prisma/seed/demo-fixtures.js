// Fictional demonstration data for Medicare HMS V2. Every name, phone number and
// address below is invented. Real patient information must never be added here.
//
// Naming convention (so demo rows are easy to recognise and never collide with
// real ones): patient UHIDs MRN-DEMO###, employee codes EMP-DEMO-D## / EMP-DEMO-N##,
// appointment numbers DEMO-APT-###, lab orders DEMO-LAB-###, prescriptions
// DEMO-RX-###, invoices DEMO-INV-###, receipts DEMO-RCT-###. Phone numbers use the
// block "+91 90000 0xxxx" and email addresses use the reserved ".test" domain.

const DOMAIN = 'medicare-demo.test';
const phone = n => `+91 90000 ${String(n).padStart(5, '0')}`;
const email = (first, last, prefix = '') => `${prefix}${first}.${last}`.toLowerCase() + `@${DOMAIN}`;

// [key, first, last, dob, gender, bloodGroup, city, allergies, daysAgoRegistered, primaryDoctor]
const PATIENT_ROWS = [
  ['P01', 'Aarav', 'Sharma', '1988-03-14', 'MALE', 'B_POS', 'Pune', 'None known', 28, 'D01'],
  ['P02', 'Ananya', 'Iyer', '1995-07-22', 'FEMALE', 'O_POS', 'Chennai', 'Penicillin', 26, 'D02'],
  ['P03', 'Rohan', 'Mehta', '1979-11-05', 'MALE', 'A_POS', 'Mumbai', null, 24, 'D04'],
  ['P04', 'Priya', 'Nair', '1992-01-30', 'FEMALE', 'AB_POS', 'Kochi', 'Dust, pollen', 21, 'D06'],
  ['P05', 'Vikram', 'Singh', '1965-09-18', 'MALE', 'O_NEG', 'Jaipur', 'Sulfa drugs', 19, 'D03'],
  ['P06', 'Sneha', 'Patil', '2001-05-09', 'FEMALE', 'B_NEG', 'Nashik', 'None known', 17, 'D01'],
  ['P07', 'Arjun', 'Reddy', '1983-12-02', 'MALE', 'A_NEG', 'Hyderabad', null, 15, 'D02'],
  ['P08', 'Kavya', 'Krishnan', '1998-08-25', 'FEMALE', 'O_POS', 'Bengaluru', 'Latex', 12, 'D06'],
  ['P09', 'Imran', 'Khan', '1971-04-11', 'MALE', 'B_POS', 'Lucknow', 'None known', 10, 'D01'],
  ['P10', 'Divya', 'Joshi', '1990-10-07', 'FEMALE', 'A_POS', 'Ahmedabad', null, 8, 'D04'],
  ['P11', 'Siddharth', 'Bose', '1958-02-20', 'MALE', 'AB_NEG', 'Kolkata', 'Aspirin', 6, 'D01'],
  ['P12', 'Meera', 'Choudhury', '2015-06-15', 'FEMALE', 'O_POS', 'Pune', 'None known', 4, 'D05'],
  ['P13', 'Aditya', 'Kulkarni', '2018-09-03', 'MALE', 'A_POS', 'Pune', 'Peanuts', 3, 'D05'],
  ['P14', 'Lakshmi', 'Venkatesh', '1952-12-28', 'FEMALE', 'B_POS', 'Chennai', null, 2, 'D02'],
  ['P15', 'Nikhil', 'Agarwal', '1986-06-17', 'MALE', 'UNKNOWN', 'Delhi', 'None known', 1, 'D03']
];

const PATIENTS = PATIENT_ROWS.map(([key, first, last, dob, gender, bloodGroup, city, allergies, daysAgo, doctor], index) => ({
  key,
  uhid: `MRN-DEMO${String(index + 1).padStart(3, '0')}`,
  firstName: first,
  lastName: last,
  dateOfBirth: dob,
  gender,
  bloodGroup,
  phone: phone(index + 1),
  email: email(first, last),
  address: `${10 + index}, Demo Residency, Sample Road, ${city}`,
  emergencyContactName: `${last} family (demo)`,
  emergencyContactPhone: phone(500 + index),
  allergies,
  daysAgo,
  doctor
}));

// [key, first, last, gender, specialization, department, years, fee, qualification, room, days]
const DOCTOR_ROWS = [
  ['D01', 'Rajesh', 'Menon', 'MALE', 'General Medicine', 'General Medicine', 14, 500, 'MBBS, MD (General Medicine)', 'OPD-101', [1, 2, 3, 4, 5, 6]],
  ['D02', 'Anjali', 'Kulkarni', 'FEMALE', 'Cardiology', 'Cardiology', 18, 900, 'MBBS, MD, DM (Cardiology)', 'OPD-201', [1, 2, 3, 4, 5]],
  ['D03', 'Sandeep', 'Iyer', 'MALE', 'Neurology', 'Neurology', 12, 1000, 'MBBS, MD, DM (Neurology)', 'OPD-202', [1, 3, 5]],
  ['D04', 'Meera', 'Deshpande', 'FEMALE', 'Orthopedics', 'Orthopedics', 10, 800, 'MBBS, MS (Orthopedics)', 'OPD-103', [2, 3, 4, 5, 6]],
  ['D05', 'Farhan', 'Qureshi', 'MALE', 'Pediatrics', 'Pediatrics', 9, 600, 'MBBS, MD (Pediatrics)', 'OPD-104', [1, 2, 3, 4, 5, 6]],
  ['D06', 'Kavita', 'Rao', 'FEMALE', 'Dermatology', 'General Medicine', 8, 700, 'MBBS, MD (Dermatology)', 'OPD-105', [1, 2, 4, 5]]
];

const DOCTORS = DOCTOR_ROWS.map(([key, first, last, gender, specialization, department, years, fee, qualification, room, days], index) => ({
  key,
  employeeCode: `EMP-DEMO-D${String(index + 1).padStart(2, '0')}`,
  firstName: first,
  lastName: last,
  gender,
  email: email(first, last, 'dr.'),
  phone: phone(1000 + index),
  dateOfBirth: `${1968 + index * 2}-0${(index % 9) + 1}-1${index}`,
  address: `${20 + index}, Demo Colony, Sample Nagar`,
  qualification,
  department,
  joiningDate: `${2026 - Math.min(years, 9)}-04-01`,
  specialization,
  medicalRegistrationNumber: `DEMO-MC-${1001 + index}`,
  registrationCouncil: 'Demo State Medical Council',
  opdRoom: room,
  consultationFee: fee,
  experienceYears: years,
  bio: `${specialization} consultant with ${years} years of experience. Fictional demonstration profile.`,
  schedules: days.map(day => ({ dayOfWeek: day, startTime: '09:00', endTime: day === 6 ? '13:00' : '17:00', slotMinutes: 30 }))
}));

// [key, first, last, gender, department, shifts, years, status]
const NURSE_ROWS = [
  ['N01', 'Sunita', 'Pawar', 'FEMALE', 'Nursing', ['MORNING'], 8, 'ACTIVE'],
  ['N02', 'Rekha', 'Naidu', 'FEMALE', 'Nursing', ['EVENING'], 6, 'ACTIVE'],
  ['N03', 'Joseph', 'Thomas', 'MALE', 'Emergency Medicine', ['NIGHT'], 10, 'ACTIVE'],
  ['N04', 'Pooja', 'Bhatt', 'FEMALE', 'Pediatrics', ['MORNING', 'EVENING'], 5, 'ACTIVE'],
  ['N05', 'Anita', 'Dsouza', 'FEMALE', 'Cardiology', ['MORNING'], 7, 'ACTIVE'],
  ['N06', 'Ramesh', 'Gowda', 'MALE', 'General Medicine', ['EVENING', 'NIGHT'], 4, 'ACTIVE'],
  ['N07', 'Fatima', 'Shaikh', 'FEMALE', 'Orthopedics', ['MORNING'], 3, 'ACTIVE'],
  ['N08', 'Deepa', 'Menon', 'FEMALE', 'Nursing', ['NIGHT'], 9, 'ON_LEAVE']
];

const NURSES = NURSE_ROWS.map(([key, first, last, gender, department, shifts, years, status], index) => ({
  key,
  employeeCode: `EMP-DEMO-N${String(index + 1).padStart(2, '0')}`,
  firstName: first,
  lastName: last,
  gender,
  email: email(first, last, 'nurse.'),
  phone: phone(2000 + index),
  dateOfBirth: `${1985 + (index % 8)}-0${(index % 9) + 1}-2${index % 9}`,
  address: `${40 + index}, Demo Staff Quarters, Sample Nagar`,
  qualification: 'B.Sc Nursing',
  department,
  joiningDate: `${2026 - Math.min(years, 8)}-06-01`,
  nursingQualification: years > 6 ? 'B.Sc Nursing, Critical Care Certificate' : 'B.Sc Nursing',
  nursingRegistrationNumber: `DEMO-NRS-${2001 + index}`,
  experienceYears: years,
  availableShifts: shifts,
  status
}));

// dayOffset is relative to today in hospital time. Each doctor has at most one
// appointment per slot, so nothing overlaps.
const APPOINTMENTS = [
  { key: 'A01', patient: 'P01', doctor: 'D01', day: -9, hour: 10, min: 0, type: 'CONSULTATION', reason: 'Persistent cough for two weeks', status: 'COMPLETED' },
  { key: 'A02', patient: 'P02', doctor: 'D02', day: -8, hour: 11, min: 0, type: 'CONSULTATION', reason: 'Occasional palpitations', status: 'COMPLETED' },
  { key: 'A03', patient: 'P03', doctor: 'D04', day: -7, hour: 9, min: 30, type: 'CONSULTATION', reason: 'Right knee pain on climbing stairs', status: 'COMPLETED' },
  { key: 'A04', patient: 'P04', doctor: 'D06', day: -6, hour: 12, min: 0, type: 'CONSULTATION', reason: 'Itchy skin rash', status: 'COMPLETED' },
  { key: 'A05', patient: 'P05', doctor: 'D03', day: -5, hour: 10, min: 30, type: 'CONSULTATION', reason: 'Recurrent headaches', status: 'COMPLETED' },
  { key: 'A06', patient: 'P06', doctor: 'D01', day: -4, hour: 15, min: 0, type: 'FOLLOW_UP', reason: 'Review of cough', status: 'NO_SHOW' },
  { key: 'A07', patient: 'P12', doctor: 'D05', day: -3, hour: 10, min: 0, type: 'CONSULTATION', reason: 'Fever in child', status: 'COMPLETED' },
  { key: 'A08', patient: 'P07', doctor: 'D02', day: -2, hour: 11, min: 30, type: 'FOLLOW_UP', reason: 'Review of ECG and blood tests', status: 'COMPLETED' },
  { key: 'A09', patient: 'P08', doctor: 'D06', day: -1, hour: 14, min: 0, type: 'CONSULTATION', reason: 'Acne treatment', status: 'CANCELLED', cancelReason: 'Patient travelling (demo)' },
  { key: 'A10', patient: 'P09', doctor: 'D01', day: 0, hour: 9, min: 0, type: 'CONSULTATION', reason: 'Fever and body ache', status: 'AUTO' },
  { key: 'A11', patient: 'P10', doctor: 'D04', day: 0, hour: 11, min: 0, type: 'CONSULTATION', reason: 'Lower back pain', status: 'AUTO' },
  { key: 'A12', patient: 'P13', doctor: 'D05', day: 0, hour: 16, min: 0, type: 'CONSULTATION', reason: 'Routine pediatric check-up', status: 'AUTO' },
  { key: 'A13', patient: 'P14', doctor: 'D02', day: 1, hour: 10, min: 0, type: 'CONSULTATION', reason: 'Blood pressure review', status: 'SCHEDULED' },
  { key: 'A14', patient: 'P15', doctor: 'D03', day: 2, hour: 11, min: 0, type: 'TELECONSULTATION', reason: 'Migraine follow-up call', status: 'SCHEDULED' },
  { key: 'A15', patient: 'P11', doctor: 'D01', day: 3, hour: 9, min: 30, type: 'CONSULTATION', reason: 'Diabetes check', status: 'SCHEDULED' }
];

const SUPPLIERS = [
  { name: 'Demo MediSupply Pvt Ltd', contact: 'Demo Contact', phone: phone(3001), email: `orders@${DOMAIN}`, address: '1, Demo Industrial Estate, Sample City' },
  { name: 'Demo HealthCare Distributors', contact: 'Demo Contact', phone: phone(3002), email: `sales@${DOMAIN}`, address: '2, Demo Trade Centre, Sample City' }
];

// Stock batches: days is the expiry offset from today. Negative days = already
// expired (kept to show expiry reporting). A medicine with no batches is out of stock.
const MEDICINES = [
  { key: 'PARA500', name: 'Paracetamol', generic: 'Paracetamol', strength: '500 mg', form: 'TABLET', category: 'Pain relief', mfr: 'Sunrise Pharma (demo)', price: 2, reorder: 100, batches: [['DEMO-PA-001', 540, 400, 1]] },
  { key: 'IBU400', name: 'Ibuprofen', generic: 'Ibuprofen', strength: '400 mg', form: 'TABLET', category: 'Pain relief', mfr: 'Sunrise Pharma (demo)', price: 3, reorder: 80, batches: [['DEMO-IB-001', 365, 250, 1], ['DEMO-IB-OLD', -30, 20, 1]] },
  { key: 'AMOX500', name: 'Amoxicillin', generic: 'Amoxicillin', strength: '500 mg', form: 'CAPSULE', category: 'Antibiotics', mfr: 'Lifeline Labs (demo)', price: 8, reorder: 60, batches: [['DEMO-AM-001', 420, 180, 2]] },
  { key: 'AZI500', name: 'Azithromycin', generic: 'Azithromycin', strength: '500 mg', form: 'TABLET', category: 'Antibiotics', mfr: 'Lifeline Labs (demo)', price: 22, reorder: 30, batches: [['DEMO-AZ-001', 300, 15, 2]] },
  { key: 'CIP500', name: 'Ciprofloxacin', generic: 'Ciprofloxacin', strength: '500 mg', form: 'TABLET', category: 'Antibiotics', mfr: 'Lifeline Labs (demo)', price: 12, reorder: 25, batches: [['DEMO-CI-001', 280, 8, 2]] },
  { key: 'CET10', name: 'Cetirizine', generic: 'Cetirizine', strength: '10 mg', form: 'TABLET', category: 'Antihistamines', mfr: 'Greenleaf Remedies (demo)', price: 2, reorder: 60, batches: [['DEMO-CE-001', 500, 220, 1]] },
  { key: 'OME20', name: 'Omeprazole', generic: 'Omeprazole', strength: '20 mg', form: 'CAPSULE', category: 'Gastrointestinal', mfr: 'Greenleaf Remedies (demo)', price: 5, reorder: 60, batches: [['DEMO-OM-001', 450, 160, 1]] },
  { key: 'MET500', name: 'Metformin', generic: 'Metformin', strength: '500 mg', form: 'TABLET', category: 'Antidiabetics', mfr: 'Sunrise Pharma (demo)', price: 3, reorder: 100, batches: [['DEMO-ME-001', 600, 300, 1]] },
  { key: 'AML5', name: 'Amlodipine', generic: 'Amlodipine', strength: '5 mg', form: 'TABLET', category: 'Cardiovascular', mfr: 'Heartwell Pharma (demo)', price: 4, reorder: 80, batches: [['DEMO-AL-001', 480, 260, 1]] },
  { key: 'ATO10', name: 'Atorvastatin', generic: 'Atorvastatin', strength: '10 mg', form: 'TABLET', category: 'Cardiovascular', mfr: 'Heartwell Pharma (demo)', price: 9, reorder: 50, batches: [] },
  { key: 'VITD', name: 'Vitamin D3', generic: 'Cholecalciferol', strength: '60000 IU', form: 'CAPSULE', category: 'Vitamins', mfr: 'Greenleaf Remedies (demo)', price: 25, reorder: 30, batches: [['DEMO-VD-001', 400, 90, 2]] },
  { key: 'VITB', name: 'Vitamin B-Complex', generic: 'B-Complex', strength: null, form: 'CAPSULE', category: 'Vitamins', mfr: 'Greenleaf Remedies (demo)', price: 3, reorder: 50, batches: [['DEMO-VB-001', 40, 120, 2]] },
  { key: 'COUGH', name: 'Dextromethorphan Cough Syrup', generic: 'Dextromethorphan', strength: '100 ml', form: 'SYRUP', category: 'Respiratory', mfr: 'Lifeline Labs (demo)', price: 85, reorder: 20, batches: [['DEMO-CS-001', 330, 45, 1]] },
  { key: 'PARASYR', name: 'Paracetamol Syrup', generic: 'Paracetamol', strength: '250 mg/5 ml', form: 'SYRUP', category: 'Pain relief', mfr: 'Sunrise Pharma (demo)', price: 60, reorder: 25, batches: [['DEMO-PS-001', 360, 70, 1]] },
  { key: 'DICLOGEL', name: 'Diclofenac Gel', generic: 'Diclofenac', strength: '30 g', form: 'OINTMENT', category: 'Pain relief', mfr: 'Heartwell Pharma (demo)', price: 110, reorder: 15, batches: [['DEMO-DG-001', 600, 40, 1]] }
];

const LAB_TESTS = [
  { code: 'DEMO-CBC', name: 'Complete Blood Count', category: 'Haematology', price: 350, sample: 'Blood', unit: 'g/dL', range: 'Hb 12.0 – 17.0', hours: 6 },
  { code: 'DEMO-FBG', name: 'Fasting Blood Glucose', category: 'Biochemistry', price: 150, sample: 'Blood', unit: 'mg/dL', range: '70 – 100', hours: 4 },
  { code: 'DEMO-HBA1C', name: 'HbA1c', category: 'Biochemistry', price: 600, sample: 'Blood', unit: '%', range: '4.0 – 5.6', hours: 24 },
  { code: 'DEMO-LIPID', name: 'Lipid Profile', category: 'Biochemistry', price: 700, sample: 'Blood', unit: 'mg/dL', range: 'Total cholesterol < 200', hours: 24 },
  { code: 'DEMO-LFT', name: 'Liver Function Test', category: 'Biochemistry', price: 800, sample: 'Blood', unit: 'U/L', range: 'ALT 7 – 56', hours: 24 },
  { code: 'DEMO-KFT', name: 'Serum Creatinine', category: 'Biochemistry', price: 650, sample: 'Blood', unit: 'mg/dL', range: '0.6 – 1.3', hours: 12 },
  { code: 'DEMO-TSH', name: 'Thyroid Stimulating Hormone', category: 'Endocrinology', price: 500, sample: 'Blood', unit: 'mIU/L', range: '0.4 – 4.0', hours: 24 },
  { code: 'DEMO-VITD', name: 'Vitamin D (25-OH)', category: 'Endocrinology', price: 1200, sample: 'Blood', unit: 'ng/mL', range: '30 – 100', hours: 48 },
  { code: 'DEMO-URINE', name: 'Urine Routine Examination', category: 'Urinalysis', price: 200, sample: 'Urine', unit: null, range: 'See report', hours: 4 },
  { code: 'DEMO-CRP', name: 'C-Reactive Protein', category: 'Immunology', price: 450, sample: 'Blood', unit: 'mg/L', range: '< 5', hours: 12 }
];

// plan: how far the order has progressed. Results are fictional placeholders.
const LAB_ORDERS = [
  { number: 'DEMO-LAB-001', patient: 'P01', doctor: 'D01', day: -9, tests: ['DEMO-CBC', 'DEMO-CRP'], priority: 'ROUTINE', plan: 'VERIFIED', values: { 'DEMO-CBC': ['13.8', 'NORMAL'], 'DEMO-CRP': ['8', 'HIGH'] } },
  { number: 'DEMO-LAB-002', patient: 'P02', doctor: 'D02', day: -8, tests: ['DEMO-LIPID', 'DEMO-FBG'], priority: 'ROUTINE', plan: 'VERIFIED', values: { 'DEMO-LIPID': ['185', 'NORMAL'], 'DEMO-FBG': ['92', 'NORMAL'] } },
  { number: 'DEMO-LAB-003', patient: 'P05', doctor: 'D03', day: -5, tests: ['DEMO-CBC', 'DEMO-TSH'], priority: 'ROUTINE', plan: 'COMPLETED', values: { 'DEMO-CBC': ['14.2', 'NORMAL'], 'DEMO-TSH': ['5.1', 'HIGH'] } },
  { number: 'DEMO-LAB-004', patient: 'P03', doctor: 'D04', day: -7, tests: ['DEMO-VITD', 'DEMO-CRP'], priority: 'ROUTINE', plan: 'PARTIAL', values: { 'DEMO-VITD': ['24', 'LOW'] } },
  { number: 'DEMO-LAB-005', patient: 'P07', doctor: 'D02', day: -2, tests: ['DEMO-HBA1C'], priority: 'ROUTINE', plan: 'SAMPLE' },
  { number: 'DEMO-LAB-006', patient: 'P10', doctor: 'D04', day: 0, tests: ['DEMO-URINE'], priority: 'ROUTINE', plan: 'ORDERED' },
  { number: 'DEMO-LAB-007', patient: 'P11', doctor: 'D01', day: 0, tests: ['DEMO-FBG', 'DEMO-HBA1C'], priority: 'URGENT', plan: 'ORDERED' },
  { number: 'DEMO-LAB-008', patient: 'P04', doctor: 'D06', day: -6, tests: ['DEMO-CBC'], priority: 'ROUTINE', plan: 'CANCELLED' }
];

const PRESCRIPTIONS = [
  { number: 'DEMO-RX-001', patient: 'P01', doctor: 'D01', day: -9, diagnosis: 'Upper respiratory infection (demo)', plan: 'DISPENSE', items: [['PARA500', '1 tablet', 'Three times daily', 5, 10], ['CET10', '1 tablet', 'Once at night', 5, 5], ['COUGH', '10 ml', 'Twice daily', 5, 1]] },
  { number: 'DEMO-RX-002', patient: 'P02', doctor: 'D02', day: -8, diagnosis: 'Palpitations under evaluation (demo)', plan: 'DISPENSE', items: [['AML5', '1 tablet', 'Once daily', 30, 30], ['VITD', '1 capsule', 'Once weekly', 28, 4]] },
  { number: 'DEMO-RX-003', patient: 'P03', doctor: 'D04', day: -7, diagnosis: 'Knee pain (demo)', plan: 'ISSUED', items: [['IBU400', '1 tablet', 'Twice daily after food', 7, 14], ['OME20', '1 capsule', 'Once before breakfast', 7, 7]] },
  { number: 'DEMO-RX-004', patient: 'P12', doctor: 'D05', day: -3, diagnosis: 'Fever in child (demo)', plan: 'ISSUED', items: [['PARASYR', '5 ml', 'Every 6 hours if fever', 3, 1]] },
  { number: 'DEMO-RX-005', patient: 'P05', doctor: 'D03', day: -5, diagnosis: 'Headache (demo)', plan: 'CANCELLED', items: [['PARA500', '1 tablet', 'When required', 5, 10]] }
];

// Invoices are built through the billing service, so totals and payment limits
// are computed and enforced by the same code the application uses.
// pay: list of payments; amount 'FULL' pays the remaining balance.
const INVOICES = [
  { number: 'DEMO-INV-001', patient: 'P01', day: -9, appt: 'A01', labs: ['DEMO-LAB-001'], rx: ['DEMO-RX-001'], discount: 0, taxPct: 0, pay: [{ receipt: 'DEMO-RCT-001', amount: 'FULL', method: 'CASH' }] },
  { number: 'DEMO-INV-002', patient: 'P02', day: -8, appt: 'A02', labs: ['DEMO-LAB-002'], rx: ['DEMO-RX-002'], discount: 100, taxPct: 0, pay: [{ receipt: 'DEMO-RCT-002', amount: 'FULL', method: 'UPI' }] },
  { number: 'DEMO-INV-003', patient: 'P03', day: -7, appt: 'A03', labs: [], rx: [], discount: 0, taxPct: 0, pay: [{ receipt: 'DEMO-RCT-003', amount: 400, method: 'CARD' }] },
  { number: 'DEMO-INV-004', patient: 'P04', day: -6, appt: 'A04', labs: [], rx: [], discount: 0, taxPct: 0, pay: [] },
  { number: 'DEMO-INV-005', patient: 'P05', day: -5, appt: 'A05', labs: ['DEMO-LAB-003'], rx: [], discount: 0, taxPct: 5, pay: [{ receipt: 'DEMO-RCT-004', amount: 1000, method: 'BANK_TRANSFER' }] },
  { number: 'DEMO-INV-006', patient: 'P12', day: -3, appt: 'A07', labs: [], rx: [], discount: 0, taxPct: 0, pay: [{ receipt: 'DEMO-RCT-005', amount: 'FULL', method: 'CASH' }] },
  { number: 'DEMO-INV-007', patient: 'P07', day: -2, appt: 'A08', labs: ['DEMO-LAB-005'], rx: [], discount: 50, taxPct: 0, pay: [{ receipt: 'DEMO-RCT-006', amount: 500, method: 'CASH' }, { receipt: 'DEMO-RCT-007', amount: 'FULL', method: 'UPI' }] },
  { number: 'DEMO-INV-008', patient: 'P09', day: 0, appt: 'A10', labs: [], rx: [], discount: 0, taxPct: 0, pay: [] },
  { number: 'DEMO-INV-009', patient: 'P10', day: 0, appt: 'A11', labs: ['DEMO-LAB-006'], rx: [], discount: 0, taxPct: 5, pay: [{ receipt: 'DEMO-RCT-008', amount: 500, method: 'CARD' }] },
  { number: 'DEMO-INV-010', patient: 'P13', day: 0, appt: 'A12', labs: [], rx: [], discount: 0, taxPct: 0, pay: [{ receipt: 'DEMO-RCT-009', amount: 'FULL', method: 'CASH' }] }
];

module.exports = {
  DOMAIN, PATIENTS, DOCTORS, NURSES, APPOINTMENTS, SUPPLIERS, MEDICINES,
  LAB_TESTS, LAB_ORDERS, PRESCRIPTIONS, INVOICES
};
