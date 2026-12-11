import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { markDocumentPrinted, printWithTitle, usePrintedDocs } from '../utils/printedDocs';
import hospitalLogo from '../assets/shri-krishna-logo.jpeg';
import { Badge, Modal } from './ui';

// Printable records: registration form, prescription, invoice, payment receipt and
// laboratory report. They use the browser's print dialog, so "Save as PDF" gives a
// PDF without any server-side PDF library. Only the sheet is printed (see the
// @media print rules in styles/app.css).

export const DEFAULT_HOSPITAL = {
  name: 'Shri Krishna Hospital',
  legalName: 'KPME/BGK/2026/00123',
  address: 'Near Bus Stand, Main Road, Jamakhandi, Dist. Bagalkot, Karnataka - 587301',
  phone: '+91 98765 43210',
  email: 'billing@shrikrishnahospital.in',
  taxNumber: '29AABCS1234F1Z5',
  website: 'www.shrikrishnahospital.in',
  emergencyPhone: '+91 98765 00108',
  opdTimings: 'Mon–Sat, 10:00 AM – 2:00 PM & 5:00 PM – 8:30 PM'
};

let cachedHospital = null;

export function useHospital() {
  const [hospital, setHospital] = useState(cachedHospital);

  useEffect(() => {
    if (cachedHospital) return undefined;

    let live = true;

    api('/dashboard/hospital')
      .then(res => {
        const merged = { ...DEFAULT_HOSPITAL, ...(res.data || {}) };
        cachedHospital = merged;
        if (live) setHospital(merged);
      })
      .catch(() => {});

    return () => { live = false; };
  }, []);

  return hospital || DEFAULT_HOSPITAL;
}

export function ageText(dateOfBirth) {
  if (!dateOfBirth) return '—';

  const born = new Date(dateOfBirth);
  if (Number.isNaN(born.getTime())) return '—';

  const now = new Date();
  let years = now.getFullYear() - born.getFullYear();
  if (now < new Date(now.getFullYear(), born.getMonth(), born.getDate())) years -= 1;

  return `${Math.max(0, years)} Yrs`;
}

const cell = { padding: '6px 8px', textAlign: 'left', verticalAlign: 'top', borderBottom: '1px solid #d4dde2' };
const boxBorder = '1px solid #9db0ba';
const grid = { width: '100%', borderCollapse: 'collapse', border: boxBorder };
const head = { ...cell, background: '#e9f3f5', border: boxBorder, fontWeight: 700, fontSize: 13 };
const body = { ...cell, border: boxBorder, fontSize: 13 };

function Sheet({ title, heading, docKey, docLabel, printTitle, onClose, hideHeader = false, hideFooter = false, pageSize = null, children }) {
  const hospital = useHospital();
  const keys = Array.isArray(docKey) ? docKey.filter(Boolean) : docKey ? [docKey] : [];
  const { isPrinted } = usePrintedDocs(keys);
  const printed = keys.some(key => isPrinted(key));
  const isA4 = pageSize === 'A4';

  function handlePrint() {
    printWithTitle(printTitle || title, () => {
      if (keys.length > 0) markDocumentPrinted(keys, docLabel || title);
    });
  }

  return (
    <Modal title={title} onClose={onClose} size="large">
      <div className={`print-area${isA4 ? ' a4-sheet' : ''}`} style={{ background: '#fff', color: '#111', padding: isA4 ? '28px 32px' : 24, borderRadius: 8 }}>
        {!hideHeader && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, borderBottom: '2px solid #087e8b', paddingBottom: 10, marginBottom: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <img src={hospitalLogo} alt={hospital.name} style={{ width: 64, height: 64, objectFit: 'contain', borderRadius: '50%' }} />
              <div>
                <h2 style={{ margin: 0, color: '#073b55', textTransform: 'uppercase' }}>{hospital.name}</h2>
                {hospital.address && <div style={{ fontSize: 12, color: '#334' }}>{hospital.address}</div>}
                <div style={{ fontSize: 12, color: '#334' }}>
                  {[hospital.phone ? `Ph: ${hospital.phone}` : null, hospital.email, hospital.taxNumber ? `GSTIN: ${hospital.taxNumber}` : null].filter(Boolean).join(' · ')}
                </div>
              </div>
            </div>
            {heading && <h3 style={{ margin: 0, letterSpacing: 1, color: '#073b55', textAlign: 'right' }}>{heading}</h3>}
          </div>
        )}
        <div className={isA4 ? 'print-area-body' : undefined} style={{ overflowX: 'auto' }}>{children}</div>
        {!hideFooter && (
          <div style={{ marginTop: 24, borderTop: '1px solid #cbd6dc', paddingTop: 8, fontSize: 11.5, color: '#445', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span>Address: {hospital.address} · Ph: {hospital.phone}</span>
            <span>24x7 Emergency: {hospital.emergencyPhone}</span>
          </div>
        )}
      </div>

      <div className="hms-modal-actions no-print">
        {printed && <Badge value="VERIFIED" label="Printed" />}
        <button type="button" className="hms-btn ghost" onClick={onClose}>Close</button>
        <button type="button" className="hms-btn primary" onClick={handlePrint}>
          {printed ? 'Print / Save PDF (Printed)' : 'Print / Save PDF'}
        </button>
      </div>
    </Modal>
  );
}

function Facts({ rows }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
      <tbody>
        {rows.filter(([, value]) => value !== null && value !== undefined && value !== '').map(([label, value]) => (
          <tr key={label}>
            <th style={{ ...cell, width: '34%', maxWidth: 190 }}>{label}</th>
            <td style={{ ...cell, whiteSpace: 'pre-wrap' }}>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Signatures({ left, right }) {
  const line = { borderTop: '1px solid #111', paddingTop: 4, minWidth: 200 };

  return (
    <div style={{ marginTop: 42, display: 'flex', justifyContent: 'space-between', gap: 24 }}>
      <div style={line}>{left}</div>
      <div style={{ ...line, textAlign: 'right' }}>{right}</div>
    </div>
  );
}

export function RegistrationSheet({ patient, onClose }) {
  const patientName = fullName(patient);

  return (
    <Sheet
      title="Patient registration form"
      heading="PATIENT REGISTRATION FORM"
      docKey={`registration:${patient.id}`}
      docLabel={`Registration form · ${patientName}`}
      printTitle={`Registration-${patientName}-${patient.uhid}`}
      onClose={onClose}
    >
      <Facts rows={[
        ['Patient ID (UHID)', patient.uhid],
        ['Name', patientName],
        ['Gender', titleCase(patient.gender)],
        ['Date of birth', formatDate(patient.dateOfBirth)],
        ['Blood group', patient.bloodGroup && patient.bloodGroup !== 'UNKNOWN' ? String(patient.bloodGroup).replace('_POS', '+').replace('_NEG', '−') : null],
        ['Phone', patient.phone],
        ['Email', patient.email],
        ['Address', patient.address],
        ['Known allergies', patient.allergies || 'None recorded'],
        ['Emergency contact', [patient.emergencyContactName, patient.emergencyContactPhone].filter(Boolean).join(' · ')],
        ['Registered on', formatDate(patient.createdAt)]
      ]}
      />
      <p style={{ marginTop: 16 }}>I confirm that the details above are correct and I consent to the hospital keeping them as part of my medical record.</p>
      <Signatures left="Patient or guardian signature" right="Registration desk" />
    </Sheet>
  );
}

function toFahrenheit(tempC) {
  if (tempC === null || tempC === undefined || Number.isNaN(Number(tempC))) return null;
  return (Number(tempC) * 9 / 5 + 32).toFixed(1);
}

export function PrescriptionSheet({ prescription, onClose }) {
  const hospital = useHospital();
  const patient = prescription.patient || {};
  const patientName = fullName(patient);
  const vitals = prescription.vitals || null;
  const tempF = toFahrenheit(vitals?.temperatureC);
  const bpText = vitals?.systolic && vitals?.diastolic ? `${vitals.systolic}/${vitals.diastolic} mmHg` : '____/____ mmHg';
  const pulseText = vitals?.pulse ? `${vitals.pulse} bpm` : '____ bpm';
  const tempText = tempF ? `${tempF} °F` : '____ °F';
  const spo2Text = vitals?.spo2 ? `${vitals.spo2}%` : '____%';
  const keys = [
    prescription.id ? `prescription:${prescription.id}` : null,
    prescription.appointmentId ? `appointment-rx:${prescription.appointmentId}` : null
  ].filter(Boolean);

  const items = prescription.items || [];
  const docRef = prescription.prescriptionNumber || prescription.appointmentNumber || '';
  const visitAt = prescription.issuedAt || prescription.scheduledStart || new Date();

  return (
    <Sheet
      title={`OPD Prescription${docRef ? ` · ${docRef}` : ''} · ${patientName}`}
      docKey={keys}
      docLabel={`Prescription · ${patientName}`}
      printTitle={`Prescription-${patientName}${docRef ? `-${docRef}` : ''}`}
      hideHeader
      hideFooter
      pageSize="A4"
      onClose={onClose}
    >
      {/* Header matching uploaded Prescription .docx header1.xml */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, borderBottom: '2px solid #087e8b', paddingBottom: 10, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <img src={hospitalLogo} alt={hospital.name} style={{ width: 68, height: 68, objectFit: 'contain', borderRadius: '50%' }} />
          <div>
            <h2 style={{ margin: 0, color: '#073b55', textTransform: 'uppercase', letterSpacing: 0.5 }}>{hospital.name}</h2>
            <div style={{ fontWeight: 700, color: '#087e8b', fontSize: 14 }}>OPD Prescription</div>
            <div style={{ fontSize: 12, color: '#445' }}>Hospital Reg.: {hospital.legalName || DEFAULT_HOSPITAL.legalName}</div>
          </div>
        </div>
        <div style={{ textAlign: 'right', fontSize: 12.5, lineHeight: 1.45 }}>
          <div><strong>{prescription.doctorName || 'Consulting Physician'}</strong></div>
          {prescription.doctorSpecialization && <div>{prescription.doctorSpecialization}</div>}
          {prescription.doctorRegNo && <div>KMC Reg. No.: {prescription.doctorRegNo}</div>}
          <div>Appointment / OPD No.: {docRef || '—'}</div>
          <div>Date: {formatDateTime(visitAt)}</div>
        </div>
      </div>

      <table style={{ ...grid, marginBottom: 10 }}>
        <tbody>
          <tr>
            <td style={body}><strong>Patient Name:</strong> {patientName}</td>
            <td style={body}><strong>Age / Gender:</strong> {ageText(patient.dateOfBirth)} / {titleCase(patient.gender || '—')}</td>
            <td style={body}><strong>UHID:</strong> {patient.uhid || '—'}</td>
          </tr>
          <tr>
            <td style={{ ...body, background: '#f7fbfc' }} colSpan={3}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                <span><strong>BP:</strong> {bpText}</span>
                <span><strong>Pulse:</strong> {pulseText}</span>
                <span><strong>Temp:</strong> {tempText}</span>
                <span><strong>SpO2:</strong> {spo2Text}</span>
                <span><strong>Weight:</strong> ____ kg</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      <div style={{ border: boxBorder, padding: '12px 14px', minHeight: 74, marginBottom: 14, fontSize: 13, lineHeight: 1.65 }}>
        {prescription.chiefComplaints && (
          <div><strong>Chief Complaints:</strong> {prescription.chiefComplaints}</div>
        )}
        <div><strong>Clinical Findings / Diagnosis:</strong> {prescription.diagnosis || '____________________________________________________________'}</div>
        <div style={{ marginTop: 4 }}><strong>Known Allergies:</strong> {patient.allergies || 'No Known Drug Allergies (NKDA)'}</div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '8px 0 8px' }}>
        <span style={{ fontSize: 30, fontWeight: 700, fontFamily: 'Georgia, serif', color: '#073b55', lineHeight: 1 }}>&#8478;</span>
        <strong style={{ fontSize: 14, color: '#073b55' }}>Medications / Prescription</strong>
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 500 }}>
        {items.length > 0 ? (
          <>
            <table style={grid}>
              <thead>
                <tr><th style={head}>#</th><th style={head}>Medicine</th><th style={head}>Dosage</th><th style={head}>Frequency</th><th style={head}>Days</th><th style={head}>Qty</th><th style={head}>Instructions</th></tr>
              </thead>
              <tbody>
                {items.map((item, index) => (
                  <tr key={item.id || index}>
                    <td style={body}>{index + 1}</td>
                    <td style={body}>{item.medicine.name}{item.medicine.strength ? ` ${item.medicine.strength}` : ''}{item.medicine.form ? ` (${titleCase(item.medicine.form)})` : ''}</td>
                    <td style={body}>{item.dosage}{item.route ? ` · ${item.route}` : ''}</td>
                    <td style={body}>{item.frequency}</td>
                    <td style={body}>{item.durationDays}</td>
                    <td style={body}>{item.quantity}</td>
                    <td style={body}>{item.instructions || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ flex: 1, minHeight: 180, border: boxBorder, borderTop: 'none', padding: 14 }} />
          </>
        ) : (
          <div style={{ flex: 1, border: boxBorder, minHeight: 500, padding: '14px 16px', fontSize: 13, color: '#667' }} />
        )}
      </div>

      {prescription.status === 'CANCELLED' && <p style={{ color: '#b4281c', fontWeight: 700, marginTop: 10 }}>This prescription has been cancelled.</p>}

      <div style={{ marginTop: 22, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 24, fontSize: 13 }}>
        <div style={{ flex: 1 }}>
          <div><strong>Advice / Investigations:</strong> {prescription.notes || '________________________________________'}</div>
          <div style={{ marginTop: 8 }}>
            <strong>Next Follow-Up:</strong> {prescription.followUpDate ? formatDate(prescription.followUpDate) : '__________________'}
          </div>
        </div>
        <div style={{ textAlign: 'right', minWidth: 220 }}>
          <div style={{ borderTop: '1px solid #111', paddingTop: 6 }}>
            <strong>{prescription.doctorName || 'Consulting Physician'}</strong>
            {prescription.doctorSpecialization && <><br /><span>{prescription.doctorSpecialization}</span></>}
            {prescription.doctorRegNo && <><br /><span>KMC Reg. no. {prescription.doctorRegNo}</span></>}
          </div>
        </div>
      </div>

      {/* Footer matching uploaded Prescription .docx footer1.xml */}
      <div style={{ marginTop: 18, borderTop: '1px solid #9db0ba', paddingTop: 8, fontSize: 11.5, color: '#445', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <div>
          <div>Address: {hospital.address}</div>
          <div>OPD Timings: {hospital.opdTimings || DEFAULT_HOSPITAL.opdTimings} · Ph: {hospital.phone}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div>24x7 Emergency: {hospital.emergencyPhone || DEFAULT_HOSPITAL.emergencyPhone}</div>
          <div>Not valid for medico-legal purposes.</div>
        </div>
      </div>
    </Sheet>
  );
}

export function InvoiceSheet({ invoice, onClose }) {
  const hospital = useHospital();
  const patient = invoice.patient || {};
  const patientName = fullName(patient);

  const apptDoc = invoice.appointment?.doctor;
  const admDoc = invoice.admission?.admittingDoctor;
  const fallbackDoc = apptDoc || admDoc;
  const consultingDoctor = invoice.consultingDoctor || (fallbackDoc?.employee
    ? {
      name: `Dr. ${fallbackDoc.employee.firstName} ${fallbackDoc.employee.lastName}`,
      specialization: fallbackDoc.specialization || null,
      department: invoice.appointment?.department?.name || null,
      regNo: fallbackDoc.medicalRegistrationNumber || null
    }
    : null);

  const doctorDisplay = consultingDoctor
    ? `${consultingDoctor.name}${consultingDoctor.specialization ? ` (${consultingDoctor.specialization})` : ''}`
    : null;

  const bedObj = invoice.admission?.bedAllocations?.[0]?.bed;
  const wardBed = invoice.wardBed || (bedObj
    ? `${bedObj.ward?.name || ''}${bedObj.roomNumber ? ` - ${bedObj.roomNumber}` : ''}${bedObj.bedNumber ? ` / Bed ${bedObj.bedNumber}` : ''}`.replace(/^\s*-\s*/, '')
    : 'Outpatient / OPD');

  const admInfo = invoice.admissionSummary || (invoice.admission ? {
    admissionNumber: invoice.admission.admissionNumber,
    admittedAt: invoice.admission.admittedAt,
    dischargedAt: invoice.admission.dischargedAt
  } : null);

  return (
    <Sheet
      title={`Invoice ${invoice.invoiceNumber} · ${patientName}`}
      docKey={`invoice:${invoice.id}`}
      docLabel={`Invoice ${invoice.invoiceNumber} · ${patientName}`}
      printTitle={`Invoice-${invoice.invoiceNumber}-${patientName}`}
      hideHeader
      hideFooter
      onClose={onClose}
    >
      {/* Header matching uploaded Invoice .docx header2.xml */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, borderBottom: '2px solid #087e8b', paddingBottom: 10, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <img src={hospitalLogo} alt={hospital.name} style={{ width: 68, height: 68, objectFit: 'contain', borderRadius: '50%' }} />
          <div>
            <h2 style={{ margin: 0, color: '#073b55', textTransform: 'uppercase', letterSpacing: 0.5 }}>{hospital.name}</h2>
            <div style={{ fontSize: 12.5, color: '#334' }}>
              GSTIN: <strong>{hospital.taxNumber || DEFAULT_HOSPITAL.taxNumber}</strong> · Reg. No.: <strong>{hospital.legalName || DEFAULT_HOSPITAL.legalName}</strong>
            </div>
            {doctorDisplay && <div style={{ fontSize: 12.5, color: '#334' }}>{doctorDisplay}</div>}
          </div>
        </div>
        <div style={{ textAlign: 'right', fontSize: 12.5, lineHeight: 1.45 }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: '#073b55', letterSpacing: 1 }}>INVOICE</div>
          <div>Invoice No.: <strong>{invoice.invoiceNumber}</strong></div>
          <div>Invoice Date: {formatDate(invoice.issuedAt)}</div>
          {invoice.dueDate && <div>Due Date: {formatDate(invoice.dueDate)}</div>}
        </div>
      </div>

      <table style={{ ...grid, marginBottom: 10 }}>
        <tbody>
          <tr>
            <td style={{ ...body, width: '50%' }}>
              <div style={{ fontWeight: 700, color: '#073b55', marginBottom: 4 }}>From</div>
              <div><strong>{hospital.name}</strong></div>
              {doctorDisplay && <div>{doctorDisplay}</div>}
              {consultingDoctor?.department && <div>Department of {consultingDoctor.department}</div>}
              <div>GSTIN: {hospital.taxNumber || DEFAULT_HOSPITAL.taxNumber}</div>
              {hospital.email && <div>{hospital.email}</div>}
              {hospital.phone && <div>{hospital.phone}</div>}
              {hospital.address && <div>{hospital.address}</div>}
            </td>
            <td style={{ ...body, width: '50%' }}>
              <div style={{ fontWeight: 700, color: '#073b55', marginBottom: 4 }}>Bill to</div>
              <div><strong>{patientName}</strong></div>
              <div>Patient ID / UHID: {patient.uhid || '—'}</div>
              <div>Age / Gender: {ageText(patient.dateOfBirth)} / {titleCase(patient.gender || '—')}</div>
              {patient.email && <div>{patient.email}</div>}
              {patient.phone && <div>{patient.phone}</div>}
              {patient.address && <div>{patient.address}</div>}
            </td>
          </tr>
          <tr>
            <td style={body}>
              <div style={{ fontWeight: 700, color: '#073b55', marginBottom: 4 }}>Consulting Doctor &amp; Ward</div>
              <div>Consultant: <strong>{doctorDisplay || 'Duty Medical Officer'}</strong></div>
              <div>Ward / Bed: {wardBed}</div>
            </td>
            <td style={body}>
              <div style={{ fontWeight: 700, color: '#073b55', marginBottom: 4 }}>Admission / Visit Details</div>
              {admInfo ? (
                <>
                  <div>Admission Date: {formatDate(admInfo.admittedAt)}</div>
                  <div>Discharge Date: {admInfo.dischargedAt ? formatDate(admInfo.dischargedAt) : 'Active'}</div>
                  <div>IPD No.: {admInfo.admissionNumber}</div>
                </>
              ) : (
                <>
                  <div>Visit Type: Outpatient / Diagnostic</div>
                  <div>Status: {titleCase(invoice.status)}</div>
                </>
              )}
            </td>
          </tr>
        </tbody>
      </table>

      <table style={grid}>
        <thead>
          <tr>
            <th style={head}>DESCRIPTION</th>
            <th style={{ ...head, textAlign: 'right' }}>RATE (INR)</th>
            <th style={{ ...head, textAlign: 'right' }}>QTY</th>
            <th style={{ ...head, textAlign: 'right' }}>TAX</th>
            <th style={{ ...head, textAlign: 'right' }}>DISC</th>
            <th style={{ ...head, textAlign: 'right' }}>AMOUNT (INR)</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map(line => (
            <tr key={line.id}>
              <td style={body}>
                <strong>{line.description}</strong>
                <br />
                <small style={{ color: '#556' }}>{titleCase(line.category)}</small>
              </td>
              <td style={{ ...body, textAlign: 'right' }}>{formatMoney(line.unitPrice)}</td>
              <td style={{ ...body, textAlign: 'right' }}>{line.quantity}</td>
              <td style={{ ...body, textAlign: 'right' }}>0.00%</td>
              <td style={{ ...body, textAlign: 'right' }}>0.00%</td>
              <td style={{ ...body, textAlign: 'right', fontWeight: 600 }}>{formatMoney(line.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table style={{ ...grid, marginTop: 10 }}>
        <tbody>
          <tr>
            <td style={{ ...body, width: '52%' }}>
              <div style={{ fontWeight: 700, color: '#073b55', marginBottom: 4 }}>Payment Instruction</div>
              <div><strong>UPI ID:</strong> shrikrishnahospital@upi</div>
              <div><strong>Make cheques payable to:</strong> {hospital.name}, Jamakhandi</div>
              <div style={{ marginTop: 4 }}>
                <strong>Bank Transfer (NEFT / RTGS):</strong><br />
                Bank: State Bank of India, Jamakhandi Branch<br />
                A/C No.: 30124567890 | IFSC: SBIN0000845
              </div>
              {invoice.payments?.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <strong>Payments Received:</strong>
                  <table style={{ ...grid, marginTop: 4 }}>
                    <thead>
                      <tr><th style={head}>Receipt</th><th style={head}>Date</th><th style={head}>Method</th><th style={{ ...head, textAlign: 'right' }}>Amount</th></tr>
                    </thead>
                    <tbody>
                      {invoice.payments.map(payment => (
                        <tr key={payment.id}>
                          <td style={body}>{payment.receiptNumber}</td>
                          <td style={body}>{formatDateTime(payment.paidAt)}</td>
                          <td style={body}>{titleCase(payment.method)}</td>
                          <td style={{ ...body, textAlign: 'right' }}>{formatMoney(payment.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </td>
            <td style={{ ...body, width: '48%', padding: 0 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>
                  {[
                    ['Subtotal:', formatMoney(invoice.subtotal)],
                    ['Discount:', `- ${formatMoney(invoice.discount)}`],
                    ['Tax:', formatMoney(invoice.tax)],
                    ['Total:', formatMoney(invoice.total)],
                    ['Amount Paid / Advance:', formatMoney(invoice.amountPaid)],
                    ['Balance Due:', formatMoney(invoice.balance)]
                  ].map(([label, value]) => {
                    const bold = ['Total:', 'Balance Due:'].includes(label);
                    return (
                      <tr key={label} style={bold ? { fontWeight: 700, background: '#f5f9fb' } : undefined}>
                        <td style={cell}>{label}</td>
                        <td style={{ ...cell, textAlign: 'right' }}>{value}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </td>
          </tr>
          <tr>
            <td style={body}>
              <strong>Notes:</strong>
              <div>1. Please retain this original invoice for insurance reimbursement and future follow-ups.</div>
              <div>2. Medicines once sold will not be taken back without a valid doctor&apos;s note.</div>
            </td>
            <td style={{ ...body, textAlign: 'right', verticalAlign: 'bottom', paddingTop: 28 }}>
              <div>___________________________</div>
              <div><strong>Authorized Signatory</strong></div>
              <div>Billing Department, {hospital.name}</div>
            </td>
          </tr>
        </tbody>
      </table>

      {/* Footer matching uploaded Invoice .docx footer2.xml */}
      <div style={{ marginTop: 18, borderTop: '1px solid #9db0ba', paddingTop: 8, fontSize: 11.5, color: '#445', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <div>
          <div>Address: {hospital.address}</div>
          <div>Ph: {hospital.phone} · Email: {hospital.email} · {hospital.website || DEFAULT_HOSPITAL.website}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div>Sunday Holiday</div>
          <div>24x7 Emergency: {hospital.emergencyPhone || DEFAULT_HOSPITAL.emergencyPhone}</div>
        </div>
      </div>
    </Sheet>
  );
}

export function ReceiptSheet({ invoice, payment, onClose }) {
  const patientName = fullName(invoice.patient);

  return (
    <Sheet
      title={`Receipt ${payment.receiptNumber}`}
      heading="PAYMENT RECEIPT"
      docKey={`receipt:${payment.id}`}
      docLabel={`Receipt ${payment.receiptNumber} · ${patientName}`}
      printTitle={`Receipt-${payment.receiptNumber}-${patientName}`}
      onClose={onClose}
    >
      <Facts rows={[
        ['Receipt no.', payment.receiptNumber],
        ['Date', formatDateTime(payment.paidAt)],
        ['Received from', `${patientName} (${invoice.patient.uhid})`],
        ['Against invoice', invoice.invoiceNumber],
        ['Payment method', titleCase(payment.method)],
        ['Reference', payment.reference],
        ['Amount received', formatMoney(payment.amount)],
        ['Invoice total', formatMoney(invoice.total)],
        ['Balance after payments', formatMoney(invoice.balance)]
      ]}
      />
      <Signatures left="Payer" right="Cashier" />
    </Sheet>
  );
}

const FLAG_NOTE = { LOW: 'Low', HIGH: 'High', CRITICAL: 'Critical', NORMAL: 'Normal' };

export function LabReportSheet({ order, onClose }) {
  const resulted = order.items.filter(item => item.result);
  const unverified = resulted.some(item => !item.result.verified);
  const patientName = fullName(order.patient);

  return (
    <Sheet
      title={`Lab report ${order.orderNumber}`}
      heading="LABORATORY REPORT"
      docKey={`lab:${order.id}`}
      docLabel={`Lab report ${order.orderNumber} · ${patientName}`}
      printTitle={`Lab-Report-${order.orderNumber}-${patientName}`}
      onClose={onClose}
    >
      <Facts rows={[
        ['Order no.', order.orderNumber],
        ['Patient', `${patientName} (${order.patient.uhid})`],
        ['Gender / Date of birth', `${titleCase(order.patient.gender)} · ${formatDate(order.patient.dateOfBirth)}`],
        ['Ordered', formatDateTime(order.orderedAt)],
        ['Ordered by', order.orderedBy],
        ['Sample barcode', order.samples?.[0]?.barcode]
      ]}
      />

      <table style={grid}>
        <thead><tr><th style={head}>Test</th><th style={head}>Result</th><th style={head}>Reference range</th><th style={head}>Flag</th><th style={head}>Remarks</th></tr></thead>
        <tbody>
          {resulted.map(item => (
            <tr key={item.id}>
              <td style={body}>{item.test.name}</td>
              <td style={{ ...body, fontWeight: 700 }}>{item.result.value} {item.result.unit || item.test.unit || ''}</td>
              <td style={body}>{item.result.referenceRange || item.test.referenceRange || '—'}</td>
              <td style={body}>{FLAG_NOTE[item.result.flag] || item.result.flag}</td>
              <td style={body}>{item.result.remarks || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {unverified && <p style={{ marginTop: 12, color: '#a35f00', fontWeight: 700 }}>Preliminary: one or more results have not been verified yet.</p>}
      {order.items.length > resulted.length && <p style={{ marginTop: 8 }}>{order.items.length - resulted.length} test(s) in this order have no result yet and are not shown.</p>}

      <Signatures left="Laboratory technician" right="Verified by" />
    </Sheet>
  );
}
