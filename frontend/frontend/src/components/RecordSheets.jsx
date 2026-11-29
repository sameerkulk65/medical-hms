import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Modal } from './ui';

// Printable records: registration form, prescription, invoice, payment receipt and
// laboratory report. They use the browser's print dialog, so "Save as PDF" gives a
// PDF without any server-side PDF library. Only the sheet is printed (see the
// @media print rules in styles/app.css).

let cachedHospital = null;

function useHospital() {
  const [hospital, setHospital] = useState(cachedHospital);

  useEffect(() => {
    if (cachedHospital) return undefined;

    let live = true;

    api('/dashboard/hospital')
      .then(res => {
        cachedHospital = res.data;
        if (live) setHospital(res.data);
      })
      .catch(() => {});

    return () => { live = false; };
  }, []);

  return hospital || { name: 'Medicare Hospital' };
}

const cell = { padding: '6px 8px', verticalAlign: 'top', textAlign: 'left' };

function Sheet({ title, heading, onClose, children }) {
  const hospital = useHospital();

  return (
    <Modal title={title} onClose={onClose} size="large">
      <div className="print-area" style={{ background: '#fff', color: '#111', padding: 24, borderRadius: 8 }}>
        <div style={{ textAlign: 'center', borderBottom: '2px solid #087e8b', paddingBottom: 10, marginBottom: 14 }}>
          <h2 style={{ margin: 0, color: '#073b55' }}>{hospital.name}</h2>
          {hospital.address && <div>{hospital.address}</div>}
          {hospital.phone && <div>Phone: {hospital.phone}</div>}
          <h3 style={{ margin: '10px 0 0', letterSpacing: 1 }}>{heading}</h3>
        </div>

        {/* wide tables scroll sideways on a phone; printing ignores this */}
        <div style={{ overflowX: 'auto' }}>{children}</div>

        <div style={{ marginTop: 28, fontSize: 12, color: '#555' }}>Printed {formatDateTime(new Date())}. This is a computer-generated record.</div>
      </div>

      <div className="hms-modal-actions">
        <button type="button" className="hms-btn ghost" onClick={onClose}>Close</button>
        <button type="button" className="hms-btn primary" onClick={() => window.print()}>Print / save as PDF</button>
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
    <div style={{ marginTop: 48, display: 'flex', justifyContent: 'space-between', gap: 24 }}>
      <div style={line}>{left}</div>
      <div style={{ ...line, textAlign: 'right' }}>{right}</div>
    </div>
  );
}

const grid = { width: '100%', borderCollapse: 'collapse', border: '1px solid #bbb' };
const head = { ...cell, background: '#e9f3f5', border: '1px solid #bbb' };
const body = { ...cell, border: '1px solid #bbb' };

export function RegistrationSheet({ patient, onClose }) {
  return (
    <Sheet title="Patient registration form" heading="PATIENT REGISTRATION FORM" onClose={onClose}>
      <Facts rows={[
        ['Patient ID (UHID)', patient.uhid],
        ['Name', fullName(patient)],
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

export function PrescriptionSheet({ prescription, onClose }) {
  return (
    <Sheet title={`Prescription ${prescription.prescriptionNumber}`} heading="PRESCRIPTION" onClose={onClose}>
      <Facts rows={[
        ['Prescription no.', prescription.prescriptionNumber],
        ['Date', formatDateTime(prescription.issuedAt)],
        ['Patient', `${fullName(prescription.patient)} (${prescription.patient.uhid})`],
        ['Diagnosis', prescription.diagnosis]
      ]}
      />

      <table style={grid}>
        <thead>
          <tr><th style={head}>#</th><th style={head}>Medicine</th><th style={head}>Dosage</th><th style={head}>Frequency</th><th style={head}>Days</th><th style={head}>Qty</th><th style={head}>Instructions</th></tr>
        </thead>
        <tbody>
          {prescription.items.map((item, index) => (
            <tr key={item.id}>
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

      {prescription.notes && <p style={{ marginTop: 12 }}><strong>Notes:</strong> {prescription.notes}</p>}
      {prescription.followUpDate && <p><strong>Follow-up:</strong> {formatDate(prescription.followUpDate)}</p>}
      {prescription.status === 'CANCELLED' && <p style={{ color: '#b4281c', fontWeight: 700 }}>This prescription has been cancelled.</p>}

      <Signatures left={`Prepared ${formatDate(prescription.issuedAt)}`} right={<>{prescription.doctorName}{prescription.doctorRegNo && <><br />Reg. no. {prescription.doctorRegNo}</>}</>} />
    </Sheet>
  );
}

export function InvoiceSheet({ invoice, onClose }) {
  return (
    <Sheet title={`Invoice ${invoice.invoiceNumber}`} heading="INVOICE" onClose={onClose}>
      <Facts rows={[
        ['Invoice no.', invoice.invoiceNumber],
        ['Date', formatDateTime(invoice.issuedAt)],
        ['Due date', invoice.dueDate ? formatDate(invoice.dueDate) : null],
        ['Patient', `${fullName(invoice.patient)} (${invoice.patient.uhid})`],
        ['Status', titleCase(invoice.status)]
      ]}
      />

      <table style={grid}>
        <thead><tr><th style={head}>Category</th><th style={head}>Description</th><th style={{ ...head, textAlign: 'right' }}>Qty</th><th style={{ ...head, textAlign: 'right' }}>Unit price</th><th style={{ ...head, textAlign: 'right' }}>Amount</th></tr></thead>
        <tbody>
          {invoice.lines.map(line => (
            <tr key={line.id}>
              <td style={body}>{titleCase(line.category)}</td><td style={body}>{line.description}</td>
              <td style={{ ...body, textAlign: 'right' }}>{line.quantity}</td>
              <td style={{ ...body, textAlign: 'right' }}>{formatMoney(line.unitPrice)}</td>
              <td style={{ ...body, textAlign: 'right' }}>{formatMoney(line.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table style={{ marginLeft: 'auto', marginTop: 12, borderCollapse: 'collapse' }}>
        <tbody>
          {[['Subtotal', invoice.subtotal], ['Discount', -invoice.discount], ['Tax', invoice.tax], ['Total', invoice.total], ['Paid', invoice.amountPaid], ['Balance due', invoice.balance]].map(([label, value]) => (
            <tr key={label} style={['Total', 'Balance due'].includes(label) ? { fontWeight: 700 } : undefined}>
              <td style={{ ...cell, paddingRight: 24 }}>{label}</td><td style={{ ...cell, textAlign: 'right' }}>{formatMoney(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {invoice.payments.length > 0 && (
        <>
          <h4 style={{ margin: '16px 0 6px' }}>Payments received</h4>
          <table style={grid}>
            <thead><tr><th style={head}>Receipt</th><th style={head}>Date</th><th style={head}>Method</th><th style={{ ...head, textAlign: 'right' }}>Amount</th></tr></thead>
            <tbody>
              {invoice.payments.map(payment => (
                <tr key={payment.id}><td style={body}>{payment.receiptNumber}</td><td style={body}>{formatDateTime(payment.paidAt)}</td><td style={body}>{titleCase(payment.method)}</td><td style={{ ...body, textAlign: 'right' }}>{formatMoney(payment.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Sheet>
  );
}

export function ReceiptSheet({ invoice, payment, onClose }) {
  return (
    <Sheet title={`Receipt ${payment.receiptNumber}`} heading="PAYMENT RECEIPT" onClose={onClose}>
      <Facts rows={[
        ['Receipt no.', payment.receiptNumber],
        ['Date', formatDateTime(payment.paidAt)],
        ['Received from', `${fullName(invoice.patient)} (${invoice.patient.uhid})`],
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

  return (
    <Sheet title={`Lab report ${order.orderNumber}`} heading="LABORATORY REPORT" onClose={onClose}>
      <Facts rows={[
        ['Order no.', order.orderNumber],
        ['Patient', `${fullName(order.patient)} (${order.patient.uhid})`],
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
