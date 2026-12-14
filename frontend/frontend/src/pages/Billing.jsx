import { useEffect, useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import { InvoiceSheet, ReceiptSheet } from '../components/RecordSheets';
import { usePrintedDocs } from '../utils/printedDocs';

const CATEGORIES = ['CONSULTATION', 'LABORATORY', 'MEDICINE', 'ROOM', 'PROCEDURE', 'EMERGENCY', 'AMBULANCE', 'OTHER'];
const METHODS = ['CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'INSURANCE'];
const STATUSES = ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED', 'DRAFT'];

const cents = value => Math.round(Number(value || 0) * 100);

export function InvoiceModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [patient, setPatient] = useState(presetPatient || null);
  const [lines, setLines] = useState([]);
  const [discount, setDiscount] = useState('0');
  const [tax, setTax] = useState('0');
  const [dueDate, setDueDate] = useState('');
  const [billable, setBillable] = useState(null);
  const [billableError, setBillableError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Real unbilled consultations, lab tests and pharmacy sales for the patient.
  useEffect(() => {
    let cancelled = false;

    if (!patient) return undefined;

    api(`/billing/patients/${patient.id}/billable`)
      .then(res => { if (!cancelled) { setBillableError(''); setBillable(res.data); } })
      .catch(err => { if (!cancelled) setBillableError(describeError(err)); });

    return () => { cancelled = true; };
  }, [patient]);

  const pickPatient = value => { setPatient(value); setLines([]); setBillable(null); setBillableError(''); setError(''); };

  const subtotal = lines.reduce((sum, line) => sum + cents(line.unitPrice) * Number(line.quantity || 0), 0);
  const total = subtotal - cents(discount) + cents(tax);

  const sourceKey = line => line.appointmentId || line.labOrderItemId || line.pharmacySaleId;
  const addSource = entry => !lines.some(line => sourceKey(line) && sourceKey(line) === sourceKey(entry)) && setLines(list => [...list, { ...entry, unitPrice: String(entry.unitPrice) }]);
  const update = (index, key, value) => setLines(list => list.map((row, i) => (i === index ? { ...row, [key]: value } : row)));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (lines.length === 0) return setError('Add at least one line.');

    for (const [index, line] of lines.entries()) {
      if (!line.description.trim() || !(Number(line.quantity) >= 1) || !(Number(line.unitPrice) >= 0)) return setError(`Complete line ${index + 1}: description, quantity, and price.`);
    }

    if (subtotal <= 0) return setError('The invoice subtotal must be greater than zero.');
    if (cents(discount) < 0 || cents(tax) < 0) return setError('Discount and tax cannot be negative.');
    if (cents(discount) > subtotal) return setError('Discount cannot exceed the subtotal.');
    if (total <= 0) return setError('The invoice total must be greater than zero.');

    setBusy(true);

    try {
      const res = await api('/billing/invoices', {
        method: 'POST',
        body: {
          patientId: patient.id,
          discount: Number(discount || 0),
          tax: Number(tax || 0),
          dueDate: dueDate || undefined,
          lines: lines.map(line => ({
            category: line.category, description: line.description.trim(), quantity: Number(line.quantity), unitPrice: Number(line.unitPrice),
            appointmentId: line.appointmentId, labOrderItemId: line.labOrderItemId, pharmacySaleId: line.pharmacySaleId
          }))
        }
      });

      toast.success(res.message);
      onSaved(res.data);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const suggestions = billable ? [...billable.appointments, ...billable.labTests, ...billable.pharmacySales] : [];

  return (
    <Modal title="Generate invoice" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}

        <Field label="Patient *"><PatientPicker value={patient} onSelect={pickPatient} disabled={Boolean(presetPatient)} /></Field>

        {patient && (
          <div style={{ marginTop: 14 }}>
            <h4 style={{ margin: '0 0 8px' }}>Unbilled charges for this patient</h4>
            {billableError ? <ErrorBanner error={billableError} /> : !billable ? <Spinner /> : suggestions.length === 0 ? (
              <p className="hms-muted">Nothing is waiting to be billed. Add manual lines below.</p>
            ) : (
              <div className="hms-table-wrap" style={{ maxHeight: 180, overflowY: 'auto' }}>
                <table className="hms-table">
                  <tbody>
                    {suggestions.map(entry => (
                      <tr key={sourceKey(entry)}>
                        <td><Badge value="INFO" label={titleCase(entry.category)} /></td>
                        <td>{entry.description}</td>
                        <td className="num">{formatMoney(entry.unitPrice)}</td>
                        <td className="actions"><button type="button" className="hms-btn small ghost" disabled={lines.some(line => sourceKey(line) === sourceKey(entry))} onClick={() => addSource(entry)}>Add</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <h4 style={{ margin: '18px 0 8px' }}>Invoice lines</h4>
        {lines.length === 0 && <p className="hms-muted">No lines yet.</p>}
        {lines.map((line, index) => (
          <div key={index} className="hms-line-row">
            <select className="hms-input" value={line.category} onChange={event => update(index, 'category', event.target.value)} aria-label="Category" disabled={Boolean(sourceKey(line))}>
              {CATEGORIES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            <input className="hms-input desc" value={line.description} onChange={event => update(index, 'description', event.target.value)} placeholder="Description" aria-label="Description" />
            <input className="hms-input" type="number" min="1" value={line.quantity} onChange={event => update(index, 'quantity', event.target.value)} aria-label="Quantity" />
            <input className="hms-input" type="number" min="0" step="0.01" value={line.unitPrice} onChange={event => update(index, 'unitPrice', event.target.value)} aria-label="Unit price" />
            <button type="button" className="hms-btn small danger-ghost" aria-label="Remove line" onClick={() => setLines(list => list.filter((_, i) => i !== index))}>×</button>
          </div>
        ))}
        <button type="button" className="hms-btn ghost" onClick={() => setLines(list => [...list, { category: 'OTHER', description: '', quantity: 1, unitPrice: '0' }])}>+ Add manual line</button>

        <div className="hms-form-grid" style={{ marginTop: 16 }}>
          <Field label="Discount"><input type="number" min="0" step="0.01" value={discount} onChange={event => setDiscount(event.target.value)} /></Field>
          <Field label="Tax"><input type="number" min="0" step="0.01" value={tax} onChange={event => setTax(event.target.value)} /></Field>
          <Field label="Due date"><input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} /></Field>
        </div>

        <div className="hms-totals">
          <div><span>Subtotal</span><span>{formatMoney(subtotal / 100)}</span></div>
          <div><span>Discount</span><span>− {formatMoney(Number(discount || 0))}</span></div>
          <div><span>Tax</span><span>{formatMoney(Number(tax || 0))}</span></div>
          <div className="grand"><span>Total</span><span>{formatMoney(total / 100)}</span></div>
        </div>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Generating…' : 'Generate invoice'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function InvoiceDetail({ invoiceId, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast, confirm } = useFeedback();
  const detail = useAsync(() => api(`/billing/invoices/${invoiceId}`).then(res => res.data), [invoiceId]);
  const invoice = detail.data;
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('CASH');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(null); // { kind: 'invoice' } or { kind: 'receipt', payment }
  const { isPrinted } = usePrintedDocs(invoice ? [`invoice:${invoice.id}`, ...invoice.payments.map(payment => `receipt:${payment.id}`)] : []);

  useEffect(() => {
    if (invoice) setAmount(String(invoice.balance));
  }, [invoice]);

  async function pay(event) {
    event.preventDefault();
    setError('');

    if (!(Number(amount) > 0)) return setError('Enter an amount greater than zero.');
    if (cents(amount) > cents(invoice.balance)) return setError(`The amount exceeds the outstanding balance of ${formatMoney(invoice.balance)}.`);

    setBusy(true);

    try {
      const res = await api(`/billing/invoices/${invoiceId}/payments`, { method: 'POST', body: { amount: Number(amount), method, reference: reference.trim() } });

      toast.success(res.message);
      setReference('');
      detail.reload();
      onChanged();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    const ok = await confirm({ title: 'Cancel invoice', message: `Cancel ${invoice.invoiceNumber}? Invoices with payments cannot be cancelled.`, confirmLabel: 'Cancel invoice', danger: true });

    if (!ok) return;

    try {
      const res = await api(`/billing/invoices/${invoiceId}/cancel`, { method: 'POST', body: { reason: 'Cancelled by billing staff' } });

      toast.success(res.message);
      detail.reload();
      onChanged();
    } catch (err) {
      toast.error(err);
    }
  }

  const payable = invoice && ['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status);

  return (
    <Modal title={invoice ? `Invoice ${invoice.invoiceNumber}` : 'Invoice'} onClose={onClose} size="large">
      {detail.loading && !invoice ? <Spinner /> : <ErrorBanner error={detail.error} onRetry={detail.reload} />}

      {invoice && (
        <>
          <dl className="hms-details">
            <div><dt>Patient</dt><dd>{fullName(invoice.patient)} · {invoice.patient.uhid}</dd></div>
            <div><dt>Status</dt><dd><Badge value={invoice.status} /></dd></div>
            <div><dt>Issued</dt><dd>{formatDateTime(invoice.issuedAt)}</dd></div>
            <div><dt>Due</dt><dd>{formatDate(invoice.dueDate)}</dd></div>
          </dl>

          <div className="hms-table-wrap" style={{ marginTop: 16 }}>
            <table className="hms-table">
              <thead><tr><th>Category</th><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {invoice.lines.map(line => (
                  <tr key={line.id}><td>{titleCase(line.category)}</td><td>{line.description}</td><td className="num">{line.quantity}</td><td className="num">{formatMoney(line.unitPrice)}</td><td className="num">{formatMoney(line.amount)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="hms-totals">
            <div><span>Subtotal</span><span>{formatMoney(invoice.subtotal)}</span></div>
            <div><span>Discount</span><span>− {formatMoney(invoice.discount)}</span></div>
            <div><span>Tax</span><span>{formatMoney(invoice.tax)}</span></div>
            <div className="grand"><span>Total</span><span>{formatMoney(invoice.total)}</span></div>
            <div><span>Paid</span><span>{formatMoney(invoice.amountPaid)}</span></div>
            <div className="grand"><span>Balance</span><span>{formatMoney(invoice.balance)}</span></div>
          </div>

          <h4 style={{ margin: '18px 0 8px' }}>Payments</h4>
          {invoice.payments.length === 0 ? <p className="hms-muted">No payments recorded.</p> : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Reference</th><th className="num">Amount</th><th /></tr></thead>
                <tbody>
                  {invoice.payments.map(payment => (
                    <tr key={payment.id}>
                      <td>{payment.receiptNumber}</td>
                      <td>{formatDateTime(payment.paidAt)}</td>
                      <td>{titleCase(payment.method)}</td>
                      <td>{payment.reference || '—'}</td>
                      <td className="num">{formatMoney(payment.amount)}</td>
                      <td>
                        <button type="button" className="hms-btn small ghost" onClick={() => setSheet({ kind: 'receipt', payment })}>
                          {isPrinted(`receipt:${payment.id}`) ? 'Print receipt (Printed)' : 'Print receipt'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {can('billing:payment') && payable && (
            <form onSubmit={pay} noValidate style={{ marginTop: 18 }}>
              <h4 style={{ margin: '0 0 8px' }}>Record payment</h4>
              {error && <div className="hms-error" role="alert">{error}</div>}
              <div className="hms-inline-form">
                <Field label="Amount"><input type="number" min="0" step="0.01" value={amount} onChange={event => setAmount(event.target.value)} /></Field>
                <Field label="Method"><select value={method} onChange={event => setMethod(event.target.value)}>{METHODS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
                <Field label="Reference"><input value={reference} onChange={event => setReference(event.target.value)} placeholder="Txn / cheque no." /></Field>
                <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Recording…' : 'Record payment'}</button>
              </div>
            </form>
          )}

          <div className="hms-modal-actions">
            <button type="button" className="hms-btn ghost" onClick={() => setSheet({ kind: 'invoice' })}>
              {isPrinted(`invoice:${invoice.id}`) ? 'Print invoice (Printed)' : 'Print invoice'}
            </button>
            {can('billing:refund_approve') && invoice.status !== 'CANCELLED' && invoice.payments.length === 0 && <button type="button" className="hms-btn danger-ghost" onClick={cancel}>Cancel invoice</button>}
          </div>
        </>
      )}
      {sheet?.kind === 'invoice' && <InvoiceSheet invoice={invoice} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'receipt' && <ReceiptSheet invoice={invoice} payment={sheet.payment} onClose={() => setSheet(null)} />}
    </Modal>
  );
}

export function InvoiceTable({ rows, onOpen }) {
  const { isPrinted } = usePrintedDocs(rows.map(item => `invoice:${item.id}`));

  return (
    <div className="hms-table-wrap">
      <table className="hms-table">
        <thead><tr><th>Invoice</th><th>Date</th><th>Patient</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Balance</th><th>Status</th><th /></tr></thead>
        <tbody>
          {rows.map(item => (
            <tr key={item.id}>
              <td><button type="button" className="hms-link" onClick={() => onOpen(item)}>{item.invoiceNumber}</button></td>
              <td>{formatDate(item.createdAt)}</td>
              <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
              <td className="num">{formatMoney(item.total)}</td>
              <td className="num">{formatMoney(item.amountPaid)}</td>
              <td className="num">{formatMoney(item.balance)}</td>
              <td><Badge value={item.status} />{isPrinted(`invoice:${item.id}`) && <> <Badge value="VERIFIED" label="Printed" /></>}</td>
              <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => onOpen(item)}>Open</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Billing() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(null);
  const query = useDebounced(search);

  const summary = useAsync(() => api('/billing/summary').then(res => res.data), []);
  const list = useAsync(() => api('/billing/invoices', { params: { page, limit: 12, search: query, status } }), [page, query, status]);
  const rows = list.data?.data || [];
  const refresh = () => { list.reload(); summary.reload(); };

  return (
    <>
      <PageHeader
        title="Billing & Payments"
        subtitle="Invoices, payments and outstanding balances"
        actions={can('billing:create') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ Generate invoice</button>}
      />

      <div className="hms-stats">
        <StatCard label="Total invoices" value={summary.data?.totalInvoices ?? 0} hint={summary.data?.revenueVisible ? `${formatMoney(summary.data?.billed)} billed` : undefined} loading={summary.loading && !summary.data} />
        <StatCard label="Paid invoices" value={summary.data?.paidInvoices ?? 0} tone="success" loading={summary.loading && !summary.data} />
        <StatCard label="Pending payments" value={summary.data?.pendingInvoices ?? 0} hint={summary.data?.revenueVisible ? `${formatMoney(summary.data?.outstanding)} outstanding` : undefined} tone={summary.data?.pendingInvoices ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
        {/* Revenue totals come from the server only for the hospital head. */}
        {summary.data?.revenueVisible && <StatCard label="Total revenue" value={formatMoney(summary.data?.totalRevenue)} hint={`${formatMoney(summary.data?.collectedToday)} today`} tone="success" loading={summary.loading && !summary.data} />}
      </div>

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search invoice number, patient name or UHID" />
            <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
              <option value="">All statuses</option>{STATUSES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState
            title={query || status ? 'No invoices match' : 'No invoices yet'}
            hint={!query && !status ? 'Generate an invoice from consultations, lab tests and pharmacy sales.' : undefined}
            action={!query && !status && can('billing:create') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>Generate invoice</button>}
          />
        ) : <InvoiceTable rows={rows} onOpen={item => setOpenId(item.id)} />}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {creating && <InvoiceModal onClose={() => setCreating(false)} onSaved={invoice => { setCreating(false); refresh(); setOpenId(invoice.id); }} />}
      {openId && <InvoiceDetail invoiceId={openId} onClose={() => { setOpenId(null); refresh(); }} onChanged={refresh} />}
    </>
  );
}
