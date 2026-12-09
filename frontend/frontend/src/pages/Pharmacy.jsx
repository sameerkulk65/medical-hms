import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import { PrescriptionSheet } from '../components/RecordSheets';

const FORMS = ['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'OINTMENT', 'DROPS', 'INHALER', 'IV_FLUID', 'OTHER'];
// The four categories the hospital starts with. Missing ones are offered as one-click buttons in the medicine form;
// nothing is created until someone presses a button.
const DEFAULT_CATEGORIES = ['General Medicines', 'Surgical Medicines and Supplies', 'Cardiac Medicines', 'Diabetes Medicines'];
const RX_STATUS = ['ISSUED', 'PARTIALLY_DISPENSED', 'DISPENSED', 'CANCELLED'];

const medicineLabel = item => [item.name, item.strength, titleCase(item.form)].filter(Boolean).join(' · ');

function MedicineModal({ medicine, onClose, onSaved }) {
  const { toast } = useFeedback();
  const categories = useAsync(() => api('/pharmacy/categories').then(res => res.data), []);
  const [form, setForm] = useState({
    name: medicine?.name || '', genericName: medicine?.genericName || '', strength: medicine?.strength || '',
    form: medicine?.form || 'TABLET', categoryId: medicine?.category?.id || '', manufacturer: medicine?.manufacturer || '',
    sellingPrice: medicine ? String(medicine.sellingPrice) : '0', reorderLevel: medicine?.reorderLevel ?? ''
  });
  const [newCategory, setNewCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function addCategory(preset) {
    const name = typeof preset === 'string' ? preset : newCategory;

    if (!name.trim()) return;

    try {
      const res = await api('/pharmacy/categories', { method: 'POST', body: { name: name.trim() } });

      setForm(previous => ({ ...previous, categoryId: res.data.id }));
      setNewCategory('');
      categories.reload();
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.name.trim()) return setError('Medicine name is required.');
    if (Number(form.sellingPrice) < 0 || Number.isNaN(Number(form.sellingPrice))) return setError('Enter a valid selling price.');

    const body = {
      name: form.name.trim(), genericName: form.genericName.trim(), strength: form.strength.trim(), form: form.form,
      categoryId: form.categoryId || null, manufacturer: form.manufacturer.trim(), sellingPrice: Number(form.sellingPrice),
      reorderLevel: form.reorderLevel === '' ? null : Number(form.reorderLevel)
    };

    setBusy(true);

    try {
      const res = medicine
        ? await api(`/pharmacy/medicines/${medicine.id}`, { method: 'PATCH', body })
        : await api('/pharmacy/medicines', { method: 'POST', body });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={medicine ? 'Edit medicine' : 'Add medicine'} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          <Field label="Name *"><input value={form.name} onChange={set('name')} maxLength={120} /></Field>
          <Field label="Generic name"><input value={form.genericName} onChange={set('genericName')} /></Field>
          <Field label="Strength"><input value={form.strength} onChange={set('strength')} placeholder="500 mg" /></Field>
          <Field label="Form"><select value={form.form} onChange={set('form')}>{FORMS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
          <Field label="Category">
            <select value={form.categoryId} onChange={set('categoryId')}>
              <option value="">None</option>
              {(categories.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="New category">
            <div className="hms-inline-form">
              <input value={newCategory} onChange={event => setNewCategory(event.target.value)} placeholder="e.g. Antibiotics" />
              <button type="button" className="hms-btn small ghost" onClick={() => addCategory()}>Add</button>
            </div>
            {DEFAULT_CATEGORIES.filter(name => !(categories.data || []).some(item => item.name === name)).length > 0 && (
              <div className="hms-inline-form" style={{ marginTop: 6 }}>
                {DEFAULT_CATEGORIES.filter(name => !(categories.data || []).some(item => item.name === name)).map(name => (
                  <button key={name} type="button" className="hms-btn small ghost" onClick={() => addCategory(name)}>+ {name}</button>
                ))}
              </div>
            )}
          </Field>
          <Field label="Manufacturer"><input value={form.manufacturer} onChange={set('manufacturer')} /></Field>
          <Field label="Selling price (per unit)"><input type="number" min="0" step="0.01" value={form.sellingPrice} onChange={set('sellingPrice')} /></Field>
          <Field label="Reorder level" hint="Low-stock alert at or below this quantity"><input type="number" min="0" value={form.reorderLevel} onChange={set('reorderLevel')} /></Field>
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

function StockModal({ medicine, mode, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [quantity, setQuantity] = useState('');
  const [purchasePrice, setPurchasePrice] = useState('0');
  const [batchId, setBatchId] = useState(medicine.batches[0]?.id || '');
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const receiving = mode === 'receive';

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (receiving) {
      if (!batchNumber.trim()) return setError('Batch number is required.');
      if (!expiryDate || expiryDate <= new Date().toISOString().slice(0, 10)) return setError('Expiry date must be in the future.');
      if (!(Number(quantity) >= 1)) return setError('Enter a quantity of at least 1.');
    } else {
      if (!batchId) return setError('Choose a batch.');
      if (!Number(change) || !Number.isInteger(Number(change))) return setError('Enter a whole number other than zero (negative to remove stock).');
      if (!reason.trim()) return setError('A reason is required for every adjustment.');
    }

    setBusy(true);

    try {
      const res = receiving
        ? await api(`/pharmacy/medicines/${medicine.id}/stock`, { method: 'POST', body: { batchNumber: batchNumber.trim(), expiryDate, quantity: Number(quantity), purchasePrice: Number(purchasePrice || 0) } })
        : await api(`/pharmacy/medicines/${medicine.id}/adjust`, { method: 'POST', body: { batchId, quantityChange: Number(change), reason: reason.trim() } });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${receiving ? 'Receive stock' : 'Adjust stock'}: ${medicineLabel(medicine)}`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          {receiving ? (
            <>
              <Field label="Batch number *"><input value={batchNumber} onChange={event => setBatchNumber(event.target.value)} /></Field>
              <Field label="Expiry date *"><input type="date" value={expiryDate} onChange={event => setExpiryDate(event.target.value)} /></Field>
              <Field label="Quantity *"><input type="number" min="1" value={quantity} onChange={event => setQuantity(event.target.value)} /></Field>
              <Field label="Purchase price (per unit)"><input type="number" min="0" step="0.01" value={purchasePrice} onChange={event => setPurchasePrice(event.target.value)} /></Field>
            </>
          ) : (
            <>
              <Field label="Batch *" wide>
                <select value={batchId} onChange={event => setBatchId(event.target.value)}>
                  {medicine.batches.length === 0 && <option value="">No batches with stock</option>}
                  {medicine.batches.map(batch => <option key={batch.id} value={batch.id}>{batch.batchNumber} · {batch.quantity} units · exp {formatDate(batch.expiryDate)}{batch.expired ? ' (expired)' : ''}</option>)}
                </select>
              </Field>
              <Field label="Change *" hint="Use a negative number to remove stock"><input type="number" value={change} onChange={event => setChange(event.target.value)} /></Field>
              <Field label="Reason *"><input value={reason} onChange={event => setReason(event.target.value)} placeholder="Damaged, count correction…" /></Field>
            </>
          )}
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : receiving ? 'Receive' : 'Apply adjustment'}</button>
        </div>
      </form>
    </Modal>
  );
}

function MedicinesTab() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const query = useDebounced(search);

  const categories = useAsync(() => api('/pharmacy/categories').then(res => res.data), []);
  const summary = useAsync(() => api('/pharmacy/summary').then(res => res.data), []);
  const list = useAsync(() => api('/pharmacy/medicines', { params: { page, limit: 15, search: query, status, categoryId } }), [page, query, status, categoryId]);
  const rows = list.data?.data || [];
  const manage = can('pharmacy:manage');
  const refresh = () => { setDialog(null); list.reload(); summary.reload(); };

  return (
    <>
      <div className="hms-stats">
        <StatCard label="Active medicines" value={summary.data?.medicines ?? 0} loading={summary.loading && !summary.data} />
        <StatCard label="Low stock" value={summary.data?.lowStock ?? 0} tone={summary.data?.lowStock ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
        <StatCard label="Out of stock" value={summary.data?.outOfStock ?? 0} tone={summary.data?.outOfStock ? 'danger' : 'success'} loading={summary.loading && !summary.data} />
        <StatCard label="Expiring within 60 days" value={summary.data?.nearExpiryMedicines ?? 0} hint={`${summary.data?.nearExpiryUnits ?? 0} units · ${summary.data?.expiredUnits ?? 0} already expired`} tone={summary.data?.nearExpiryMedicines ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
      </div>

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search medicine, generic name or manufacturer" />
            <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Stock filter">
              <option value="">All stock levels</option>
              <option value="LOW">Low or out of stock</option>
              <option value="OUT">Out of stock only</option>
              <option value="NEAR_EXPIRY">Expiring within 60 days</option>
              <option value="EXPIRED">Has expired stock</option>
            </select>
            <select className="hms-input" style={{ width: 'auto' }} value={categoryId} onChange={event => { setCategoryId(event.target.value); setPage(1); }} aria-label="Category filter">
              <option value="">All categories</option>
              {(categories.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            {manage && <button type="button" className="hms-btn primary" onClick={() => setDialog({ kind: 'medicine' })}>+ Add medicine</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState title={query || status || categoryId ? 'No medicines match' : 'No medicines in the inventory'} hint={manage && !query && !status && !categoryId ? 'Add a medicine, then receive its first stock batch.' : undefined} />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>Medicine</th><th>Category</th><th className="num">In stock</th><th>Level</th><th className="num">Min level</th><th>Nearest expiry</th><th className="num">Price</th><th /></tr></thead>
              <tbody>
                {rows.map(item => (
                  <tr key={item.id}>
                    <td>
                      <strong>{medicineLabel(item)}</strong>
                      {item.genericName && <><br /><small className="hms-muted">{item.genericName}</small></>}
                      {!item.isActive && <> <Badge value="INACTIVE" /></>}
                    </td>
                    <td>{item.category?.name || '—'}</td>
                    <td className="num">{item.stock}{item.expiredQuantity > 0 && <><br /><small className="hms-muted">{item.expiredQuantity} expired</small></>}</td>
                    <td><Badge value={item.stockStatus} /></td>
                    <td className="num">{item.reorderLevel ?? '—'}</td>
                    <td>{item.nearestExpiry ? formatDate(item.nearestExpiry) : '—'}{item.nearExpiryQuantity > 0 && <> <Badge value="NEAR_EXPIRY" label="Near expiry" /></>}</td>
                    <td className="num">{formatMoney(item.sellingPrice)}</td>
                    <td className="actions">
                      {manage && (
                        <>
                          <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'receive', item })}>Receive</button>{' '}
                          <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'adjust', item })}>Adjust</button>{' '}
                          <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'medicine', item })}>Edit</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {dialog?.kind === 'medicine' && <MedicineModal medicine={dialog.item} onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog?.kind === 'receive' && <StockModal medicine={dialog.item} mode="receive" onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog?.kind === 'adjust' && <StockModal medicine={dialog.item} mode="adjust" onClose={() => setDialog(null)} onSaved={refresh} />}
    </>
  );
}

export function PrescriptionModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const medicines = useAsync(() => api('/pharmacy/medicines', { params: { limit: 100 } }).then(res => res.data), []);
  const [patient, setPatient] = useState(presetPatient || null);
  const [diagnosis, setDiagnosis] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState([{ medicineId: '', dosage: '', frequency: '', durationDays: '5', quantity: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const update = (index, key, value) => setItems(list => list.map((row, i) => (i === index ? { ...row, [key]: value } : row)));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');

    for (const [index, row] of items.entries()) {
      if (!row.medicineId || !row.dosage.trim() || !row.frequency.trim() || !(Number(row.durationDays) >= 1) || !(Number(row.quantity) >= 1)) {
        return setError(`Complete medicine ${index + 1}: medicine, dosage, frequency, days and quantity.`);
      }
    }

    setBusy(true);

    try {
      const res = await api('/pharmacy/prescriptions', {
        method: 'POST',
        body: {
          patientId: patient.id, diagnosis: diagnosis.trim(), notes: notes.trim(),
          items: items.map(row => ({ medicineId: row.medicineId, dosage: row.dosage.trim(), frequency: row.frequency.trim(), durationDays: Number(row.durationDays), quantity: Number(row.quantity) }))
        }
      });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="New prescription" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={medicines.error} onRetry={medicines.reload} />

        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={setPatient} disabled={Boolean(presetPatient)} /></Field>
          <Field label="Diagnosis" wide><input value={diagnosis} onChange={event => setDiagnosis(event.target.value)} maxLength={500} /></Field>
        </div>

        <h4 style={{ margin: '18px 0 8px' }}>Medicines</h4>
        {items.map((row, index) => (
          <div key={index} className="hms-form-grid" style={{ gridTemplateColumns: '2fr 1fr 1fr 90px 90px auto', marginBottom: 10, alignItems: 'end' }}>
            <Field label="Medicine">
              <select value={row.medicineId} onChange={event => update(index, 'medicineId', event.target.value)}>
                <option value="">{medicines.loading ? 'Loading…' : 'Select'}</option>
                {(medicines.data || []).map(item => <option key={item.id} value={item.id}>{medicineLabel(item)} ({item.stock} in stock)</option>)}
              </select>
            </Field>
            <Field label="Dosage"><input value={row.dosage} onChange={event => update(index, 'dosage', event.target.value)} placeholder="1 tablet" /></Field>
            <Field label="Frequency"><input value={row.frequency} onChange={event => update(index, 'frequency', event.target.value)} placeholder="Twice daily" /></Field>
            <Field label="Days"><input type="number" min="1" value={row.durationDays} onChange={event => update(index, 'durationDays', event.target.value)} /></Field>
            <Field label="Qty"><input type="number" min="1" value={row.quantity} onChange={event => update(index, 'quantity', event.target.value)} /></Field>
            <button type="button" className="hms-btn small danger-ghost" disabled={items.length === 1} onClick={() => setItems(list => list.filter((_, i) => i !== index))}>Remove</button>
          </div>
        ))}
        <button type="button" className="hms-btn ghost" onClick={() => setItems(list => [...list, { medicineId: '', dosage: '', frequency: '', durationDays: '5', quantity: '' }])}>+ Add medicine</button>

        <Field label="Notes"><textarea value={notes} onChange={event => setNotes(event.target.value)} maxLength={1000} /></Field>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Issuing…' : 'Issue prescription'}</button>
        </div>
      </form>
    </Modal>
  );
}

function PrescriptionDetail({ prescription, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(false);
  const open = ['ISSUED', 'PARTIALLY_DISPENSED'].includes(prescription.status);

  async function dispense(allowPartial) {
    setBusy(true);
    setError('');

    try {
      const res = await api(`/pharmacy/prescriptions/${prescription.id}/dispense`, { method: 'POST', body: { allowPartial } });

      toast.success(res.message);
      onChanged();
    } catch (err) {
      const shortages = err.errors?.shortages;

      setError(shortages ? `${err.message} Short: ${shortages.map(item => `${item.medicine} (${item.missing})`).join(', ')}.` : describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    const ok = await confirm({ title: 'Cancel prescription', message: `Cancel ${prescription.prescriptionNumber}? It can no longer be dispensed.`, confirmLabel: 'Cancel prescription', danger: true });

    if (!ok) return;

    try {
      const res = await api(`/pharmacy/prescriptions/${prescription.id}/cancel`, { method: 'POST' });

      toast.success(res.message);
      onChanged();
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <Modal title={`Prescription ${prescription.prescriptionNumber}`} onClose={onClose} size="large">
      {error && <div className="hms-error" role="alert">{error}</div>}
      <dl className="hms-details">
        <div><dt>Patient</dt><dd>{fullName(prescription.patient)} · {prescription.patient.uhid}</dd></div>
        <div><dt>Doctor</dt><dd>{prescription.doctorName}</dd></div>
        <div><dt>Issued</dt><dd>{formatDateTime(prescription.issuedAt)}</dd></div>
        <div><dt>Status</dt><dd><Badge value={prescription.status} /></dd></div>
        {prescription.diagnosis && <div><dt>Diagnosis</dt><dd>{prescription.diagnosis}</dd></div>}
      </dl>

      <div className="hms-table-wrap" style={{ marginTop: 16 }}>
        <table className="hms-table">
          <thead><tr><th>Medicine</th><th>Dosage</th><th>Frequency</th><th>Days</th><th className="num">Prescribed</th><th className="num">Dispensed</th></tr></thead>
          <tbody>
            {prescription.items.map(item => (
              <tr key={item.id}>
                <td>{medicineLabel(item.medicine)}</td><td>{item.dosage}</td><td>{item.frequency}</td><td>{item.durationDays}</td>
                <td className="num">{item.quantity}</td><td className="num">{item.dispensed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {prescription.notes && <p className="hms-muted">Notes: {prescription.notes}</p>}

      <div className="hms-modal-actions">
        <button type="button" className="hms-btn ghost" onClick={() => setPrinting(true)}>Print prescription</button>
        {can('prescriptions:write') && prescription.status === 'ISSUED' && <button type="button" className="hms-btn danger-ghost" onClick={cancel}>Cancel prescription</button>}
        {can('pharmacy:dispense') && open && (
          <>
            <button type="button" className="hms-btn ghost" disabled={busy} onClick={() => dispense(true)}>Dispense available stock</button>
            <button type="button" className="hms-btn primary" disabled={busy} onClick={() => dispense(false)}>{busy ? 'Dispensing…' : 'Dispense in full'}</button>
          </>
        )}
      </div>
      {printing && <PrescriptionSheet prescription={prescription} onClose={() => setPrinting(false)} />}
    </Modal>
  );
}

function PrescriptionsTab() {
  const { can } = useAuth();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [creating, setCreating] = useState(false);

  const list = useAsync(() => api('/pharmacy/prescriptions', { params: { page, limit: 12, status } }), [page, status]);
  const rows = list.data?.data || [];

  return (
    <>
      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
              <option value="">All prescriptions</option>
              {RX_STATUS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            {can('prescriptions:write') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ New prescription</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState title="No prescriptions" hint="Prescriptions written by doctors appear here for dispensing." />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>Number</th><th>Issued</th><th>Patient</th><th>Doctor</th><th>Items</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map(item => (
                  <tr key={item.id}>
                    <td><button type="button" className="hms-link" onClick={() => setDetail(item)}>{item.prescriptionNumber}</button></td>
                    <td>{formatDateTime(item.issuedAt)}</td>
                    <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
                    <td>{item.doctorName}</td>
                    <td>{item.items.length}</td>
                    <td><Badge value={item.status} /></td>
                    <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => setDetail(item)}>{can('pharmacy:dispense') && ['ISSUED', 'PARTIALLY_DISPENSED'].includes(item.status) ? 'Dispense' : 'View'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {detail && <PrescriptionDetail prescription={detail} onClose={() => setDetail(null)} onChanged={() => { setDetail(null); list.reload(); }} />}
      {creating && <PrescriptionModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); list.reload(); }} />}
    </>
  );
}

export default function Pharmacy() {
  const { can } = useAuth();
  const [tab, setTab] = useState('medicines');

  return (
    <>
      <PageHeader title="Pharmacy" subtitle="Medicine inventory, stock and prescription dispensing" />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[{ value: 'medicines', label: 'Medicines & stock' }, ...(can('prescriptions:read') ? [{ value: 'prescriptions', label: 'Prescriptions' }] : [])]}
      />
      {tab === 'medicines' ? <MedicinesTab /> : <PrescriptionsTab />}
    </>
  );
}
