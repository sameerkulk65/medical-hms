// Fictional demonstration data for wards, admissions, discharges, insurance and
// documents. Same conventions as demo-fixtures.js: everything is invented and
// carries a DEMO identifier, so it can be recognised and is never duplicated.

const DOMAIN = 'medicare-demo.test';
const phone = n => `+91 90000 ${String(n).padStart(5, '0')}`;

// [code, name, type, floor, department, rooms: [[room, bedNumbers[], dailyRate]]]
const WARDS = [
  ['DEMO-GW1', 'General Ward A (demo)', 'GENERAL', '1', 'General Medicine', [['101', ['B1', 'B2'], 800], ['102', ['B1', 'B2'], 800], ['103', ['B1', 'B2'], 800]]],
  ['DEMO-PW1', 'Private Wing (demo)', 'PRIVATE', '2', 'General Medicine', [['201', ['B1'], 3500], ['202', ['B1'], 3500], ['203', ['B1'], 3500], ['204', ['B1'], 3500]]],
  ['DEMO-ICU', 'Intensive Care Unit (demo)', 'ICU', '1', 'Cardiology', [['ICU', ['1', '2', '3', '4'], 7500]]],
  ['DEMO-PED', 'Pediatric Ward (demo)', 'PEDIATRIC', '3', 'Pediatrics', [['301', ['B1', 'B2'], 1200], ['302', ['B1', 'B2'], 1200]]]
];

const INSURERS = [
  { code: 'DEMO-SHI', name: 'Suraksha Health Insurance Co. (demo)', phone: phone(4001), email: `claims@suraksha.${DOMAIN}`, address: '10, Demo Insurance Tower, Sample City', supportContact: 'Claims desk, 1800 000 4001 (fictional)' },
  { code: 'DEMO-AMI', name: 'Aarogya Mutual Insurance (demo)', phone: phone(4002), email: `support@aarogya.${DOMAIN}`, address: '22, Demo Business Park, Sample City', supportContact: 'Member care, 1800 000 4002 (fictional)' },
  { code: 'DEMO-BCG', name: 'Bharat Care General Insurance (demo)', phone: phone(4003), email: `help@bharatcare.${DOMAIN}`, address: '5, Demo Plaza, Sample City', supportContact: 'Hospital helpline, 1800 000 4003 (fictional)' },
  { code: 'DEMO-JSI', name: 'Jeevan Shield Insurance (demo)', phone: phone(4004), email: `tpa@jeevanshield.${DOMAIN}`, address: '41, Demo Corporate Road, Sample City', supportContact: 'TPA desk, 1800 000 4004 (fictional)' },
  { code: 'DEMO-NHA', name: 'Nirmal Health Assurance (demo)', phone: phone(4005), email: `care@nirmal.${DOMAIN}`, address: '8, Demo Garden Lane, Sample City', supportContact: 'Claims support, 1800 000 4005 (fictional)' }
];

// One policy per patient P01..P10. status/validTo make two of them unusable on purpose.
// [patient, insurer index, policyNumber, plan, holder, relationship, validFrom, validTo, sumInsured, coverage, status]
const POLICIES = [
  ['P01', 0, 'DEMO-POL-0001', 'Family Floater Plus', 'Aarav Sharma', 'SELF', '2026-01-01', '2027-12-31', 500000, 400000, 'ACTIVE'],
  ['P02', 1, 'DEMO-POL-0002', 'Individual Care', 'Ananya Iyer', 'SELF', '2026-02-01', '2027-01-31', 300000, 300000, 'ACTIVE'],
  ['P03', 2, 'DEMO-POL-0003', 'Senior Shield', 'Rohan Mehta', 'SELF', '2026-03-01', '2027-02-28', 800000, 600000, 'ACTIVE'],
  ['P04', 0, 'DEMO-POL-0004', 'Family Floater Plus', 'Rajan Nair (demo)', 'SPOUSE', '2026-01-15', '2027-01-14', 500000, 500000, 'ACTIVE'],
  ['P05', 3, 'DEMO-POL-0005', 'Critical Care Cover', 'Vikram Singh', 'SELF', '2026-04-01', '2027-03-31', 1000000, 750000, 'ACTIVE'],
  ['P06', 4, 'DEMO-POL-0006', 'Student Health', 'Mahesh Patil (demo)', 'PARENT', '2025-06-01', '2026-05-31', 200000, 200000, 'CANCELLED'],
  ['P07', 1, 'DEMO-POL-0007', 'Individual Care', 'Arjun Reddy', 'SELF', '2026-02-10', '2027-02-09', 400000, 300000, 'ACTIVE'],
  ['P08', 2, 'DEMO-POL-0008', 'Basic Cover', 'Kavya Krishnan', 'SELF', '2024-09-01', '2025-08-31', 150000, 150000, 'ACTIVE'],
  ['P09', 3, 'DEMO-POL-0009', 'Family Floater', 'Imran Khan', 'SELF', '2026-05-01', '2027-04-30', 600000, 450000, 'ACTIVE'],
  ['P10', 4, 'DEMO-POL-0010', 'Individual Care', 'Divya Joshi', 'SELF', '2026-03-15', '2027-03-14', 350000, 350000, 'ACTIVE']
];

const VERIFICATIONS = [
  { policy: 'DEMO-POL-0001', valid: true, coverage: true, eligible: true, notes: 'DEMO: confirmed with the insurer help desk (fictional call).' },
  { policy: 'DEMO-POL-0003', valid: true, coverage: true, eligible: true, notes: 'DEMO: eligibility letter checked (fictional).' },
  { policy: 'DEMO-POL-0005', valid: true, coverage: true, eligible: true, notes: 'DEMO: portal check recorded by staff (fictional).' },
  { policy: 'DEMO-POL-0008', valid: false, coverage: false, eligible: false, notes: 'DEMO: policy had lapsed (fictional).' },
  { policy: 'DEMO-POL-0010', valid: true, coverage: true, eligible: false, notes: 'DEMO: waiting period still running (fictional).' }
];

// Admissions go through the admissions service, so a bed can never be double-booked.
// bed: [ward code, room, bed number]. discharge: null for patients still admitted.
const ADMISSIONS = [
  {
    number: 'DEMO-ADM-001', patient: 'P03', doctor: 'D04', day: -6, bed: ['DEMO-GW1', '101', 'B1'], source: 'OPD',
    reason: 'Planned knee arthroscopy (demo)', diagnosis: 'Right knee meniscal tear (demo)', notes: 'Demonstration admission. Fictional record.',
    discharge: { day: -3, condition: 'RECOVERED', diagnosis: 'Right knee meniscal tear, treated', treatment: 'Arthroscopic procedure performed without complication. Pain controlled with oral medicines. Physiotherapy started. (Fictional demonstration text.)', procedures: 'Knee arthroscopy', medicines: 'Paracetamol 500 mg, one tablet three times daily for 5 days\nDiclofenac gel, apply twice daily', followUp: 'Review in the orthopedic OPD after 10 days. Avoid climbing stairs for 2 weeks.', followUpDays: 7, notes: 'Demo discharge. Not a real clinical record.' }
  },
  {
    number: 'DEMO-ADM-002', patient: 'P07', doctor: 'D02', day: -5, bed: ['DEMO-PW1', '201', 'B1'], source: 'OPD',
    reason: 'Observation after chest discomfort (demo)', diagnosis: 'Chest discomfort, cardiac cause excluded (demo)', notes: 'Demonstration admission. Fictional record.',
    discharge: { day: -2, condition: 'IMPROVED', diagnosis: 'Chest discomfort, non-cardiac', treatment: 'Monitored for 48 hours with routine tests. Symptoms settled. Advised lifestyle changes. (Fictional demonstration text.)', procedures: null, medicines: 'Omeprazole 20 mg once daily before breakfast for 14 days', followUp: 'Cardiology review in 2 weeks. Return urgently if symptoms recur.', followUpDays: 14, notes: 'Demo discharge. Not a real clinical record.' }
  },
  {
    number: 'DEMO-ADM-003', patient: 'P09', doctor: 'D01', day: -4, bed: ['DEMO-GW1', '101', 'B2'], source: 'OPD',
    reason: 'Fever with dehydration (demo)', diagnosis: 'Viral fever with dehydration (demo)', notes: 'Demonstration admission. Fictional record.',
    discharge: { day: -1, condition: 'RECOVERED', diagnosis: 'Viral fever, resolved', treatment: 'Oral and intravenous fluids, symptomatic treatment. Fever settled by day 3. (Fictional demonstration text.)', procedures: null, medicines: 'Paracetamol 500 mg when required for fever (maximum 4 a day)', followUp: 'Drink plenty of fluids. Review if fever returns.', followUpDays: null, notes: 'Demo discharge. Not a real clinical record.' }
  },
  {
    number: 'DEMO-ADM-004', patient: 'P11', doctor: 'D01', day: -2, bed: ['DEMO-GW1', '102', 'B1'], source: 'OPD', status: 'UNDER_TREATMENT',
    reason: 'Uncontrolled blood sugar (demo)', diagnosis: 'Diabetes with poor control (demo)', notes: 'Demonstration admission. Fictional record.', discharge: null
  },
  {
    number: 'DEMO-ADM-005', patient: 'P05', doctor: 'D03', day: -1, bed: ['DEMO-ICU', 'ICU', '1'], source: 'EMERGENCY',
    reason: 'Sudden severe headache with weakness (demo)', diagnosis: 'Neurological observation (demo)', notes: 'Demonstration admission. Fictional record.', discharge: null
  }
];

const PREAUTHS = [
  { number: 'DEMO-PA-001', patient: 'P05', policy: 'DEMO-POL-0005', admission: 'DEMO-ADM-005', treatment: 'ICU monitoring and neurological work-up (demo)', estimate: 180000, requested: 150000, flow: [['SUBMITTED'], ['UNDER_REVIEW']] },
  { number: 'DEMO-PA-002', patient: 'P03', policy: 'DEMO-POL-0003', admission: 'DEMO-ADM-001', treatment: 'Knee arthroscopy and two nights in a general ward (demo)', estimate: 120000, requested: 100000, flow: [['SUBMITTED'], ['APPROVED', { ref: 'DEMO-AUTH-7781', amount: 100000, note: 'Approved in full (fictional)' }]] },
  { number: 'DEMO-PA-003', patient: 'P07', policy: 'DEMO-POL-0007', admission: 'DEMO-ADM-002', treatment: 'Cardiac observation and tests (demo)', estimate: 90000, requested: 90000, flow: [['SUBMITTED']] },
  { number: 'DEMO-PA-004', patient: 'P01', policy: 'DEMO-POL-0001', admission: null, treatment: 'Planned day-care procedure (demo)', estimate: 60000, requested: 50000, flow: [] },
  { number: 'DEMO-PA-005', patient: 'P02', policy: 'DEMO-POL-0002', admission: null, treatment: 'Cardiac evaluation package (demo)', estimate: 70000, requested: 60000, flow: [['SUBMITTED'], ['MORE_INFO_REQUIRED', { note: 'Insurer asked for the latest ECG report (fictional)' }]] }
];

// Claims are raised on invoices created by the base demo seed.
const CLAIMS = [
  { number: 'DEMO-CLM-001', patient: 'P03', policy: 'DEMO-POL-0003', invoice: 'DEMO-INV-003', admission: 'DEMO-ADM-001', preauth: 'DEMO-PA-002', amount: 400, flow: [['READY_FOR_SUBMISSION'], ['SUBMITTED'], ['UNDER_REVIEW'], ['APPROVED', { approved: 400 }]], settle: [{ ref: 'DEMO-UTR-0001', amount: 400, mode: 'NEFT' }] },
  { number: 'DEMO-CLM-002', patient: 'P05', policy: 'DEMO-POL-0005', invoice: 'DEMO-INV-005', admission: 'DEMO-ADM-005', preauth: 'DEMO-PA-001', amount: 900, flow: [['READY_FOR_SUBMISSION'], ['SUBMITTED'], ['UNDER_REVIEW']], settle: [] },
  { number: 'DEMO-CLM-003', patient: 'P04', policy: 'DEMO-POL-0004', invoice: 'DEMO-INV-004', admission: null, preauth: null, amount: 700, flow: [['READY_FOR_SUBMISSION'], ['SUBMITTED']], settle: [] },
  { number: 'DEMO-CLM-004', patient: 'P09', policy: 'DEMO-POL-0009', invoice: 'DEMO-INV-008', admission: 'DEMO-ADM-003', preauth: null, amount: 500, flow: [['READY_FOR_SUBMISSION'], ['SUBMITTED'], ['PARTIALLY_APPROVED', { approved: 350 }]], settle: [{ ref: 'DEMO-UTR-0002', amount: 150, mode: 'RTGS' }] },
  { number: 'DEMO-CLM-005', patient: 'P10', policy: 'DEMO-POL-0010', invoice: 'DEMO-INV-009', admission: null, preauth: null, amount: 550, flow: [['READY_FOR_SUBMISSION'], ['SUBMITTED'], ['UNDER_REVIEW'], ['REJECTED', { reason: 'DEMO: waiting period not completed (fictional)' }]], settle: [] }
];

// Generated files so previews and downloads can be demonstrated. They are plain
// placeholder pages/images marked as demonstration material.
// kind: 'pdf' | 'png'. link: what the document is attached to.
const DOCUMENTS = [
  { key: 'demo-id-p01', kind: 'png', patient: 'P01', category: 'PATIENT_ID', title: 'Identity proof (demo)', fileName: 'identity-proof-demo.png', color: [8, 126, 139] },
  { key: 'demo-id-p02', kind: 'png', patient: 'P02', category: 'PATIENT_ID', title: 'Identity proof (demo)', fileName: 'identity-proof-demo.png', color: [7, 59, 85] },
  { key: 'demo-card-pol1', kind: 'png', patient: 'P01', category: 'INSURANCE_DOCUMENT', title: 'Insurance card (demo)', fileName: 'insurance-card-demo.png', color: [26, 127, 78], policy: 'DEMO-POL-0001' },
  { key: 'demo-card-pol3', kind: 'png', patient: 'P03', category: 'INSURANCE_DOCUMENT', title: 'Insurance card (demo)', fileName: 'insurance-card-demo.png', color: [29, 95, 168], policy: 'DEMO-POL-0003' },
  { key: 'demo-admform-005', kind: 'pdf', patient: 'P05', category: 'ADMISSION_FORM', title: 'Admission form (demo)', fileName: 'admission-form-demo.pdf', admission: 'DEMO-ADM-005', text: 'ADMISSION FORM - DEMONSTRATION DOCUMENT' },
  { key: 'demo-dsum-001', kind: 'pdf', patient: 'P03', category: 'DISCHARGE_SUMMARY', title: 'Discharge summary (demo)', fileName: 'discharge-summary-demo.pdf', admission: 'DEMO-ADM-001', text: 'DISCHARGE SUMMARY - DEMONSTRATION DOCUMENT' },
  { key: 'demo-dsum-002', kind: 'pdf', patient: 'P07', category: 'DISCHARGE_SUMMARY', title: 'Discharge summary (demo)', fileName: 'discharge-summary-demo.pdf', admission: 'DEMO-ADM-002', text: 'DISCHARGE SUMMARY - DEMONSTRATION DOCUMENT' },
  { key: 'demo-claimdoc-002', kind: 'pdf', patient: 'P05', category: 'INSURANCE_CLAIM', title: 'Claim form (demo)', fileName: 'claim-form-demo.pdf', claim: 'DEMO-CLM-002', text: 'CLAIM FORM - DEMONSTRATION DOCUMENT' }
];

module.exports = { WARDS, INSURERS, POLICIES, VERIFICATIONS, ADMISSIONS, PREAUTHS, CLAIMS, DOCUMENTS };
