import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import { LabReportSheet } from '../components/RecordSheets';

const STATUSES = ['ORDERED', 'SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED', 'CANCELLED'];
const PRIORITIES = ['ROUTINE', 'URGENT', 'STAT'];
const FLAGS = ['NORMAL', 'LOW', 'HIGH', 'CRITICAL'];

export function LabOrderModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const tests = useAsync(() => api('/lab/tests').then(res => res.data), []);
  const [patient, setPatient] = useState(presetPatient || null);
  const [priority, setPriority] = useState('ROUTINE');
  const [selected, setSelected] = useState([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const visible = (tests.data || []).filter(item => `${item.name} ${item.code}`.toLowerCase().includes(filter.toLowerCase()));
  const total = (tests.data || []).filter(item => selected.includes(item.id)).reduce((sum, item) => sum + Number(item.price), 0);
  const toggle = id => setSelected(list => (list.includes(id) ? list.filter(item => item !== id) : [...list, id]));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (selected.length === 0) return setError('Select at least one test.');

    setBusy(true);

    try {
      const res = await api('/lab/orders', { method: 'POST', body: { patientId: patient.id, priority, testIds: selected } });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="New lab order" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={tests.error} onRetry={tests.reload} />

        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={setPatient} disabled={Boolean(presetPatient)} /></Field>
          <Field label="Priority">
            <select value={priority} onChange={event => setPriority(event.target.value)}>{PRIORITIES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select>
          </Field>
          <Field label="Find a test"><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Name or code" /></Field>
        </div>

        <h4 style={{ margin: '16px 0 8px' }}>Tests ({selected.length} selected · {formatMoney(total)})</h4>
        {tests.loading ? <Spinner /> : visible.length === 0 ? (
          <EmptyState title="No tests in the catalogue" hint="Add tests on the Test catalogue tab first." />
        ) : (
          <div className="hms-table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
            <table className="hms-table">
              <tbody>
                {visible.map(item => (
                  <tr key={item.id}>
                    <td style={{ width: 40 }}><input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggle(item.id)} aria-label={`Select ${item.name}`} /></td>
                    <td><strong>{item.name}</strong><br /><small className="hms-muted">{item.code} · {item.category.name}</small></td>
                    <td className="num">{formatMoney(item.price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Ordering…' : 'Create order'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ResultForm({ item, onSaved }) {
  const { toast } = useFeedback();
  const [value, setValue] = useState(item.result?.value || '');
  const [flag, setFlag] = useState(item.result?.flag || 'NORMAL');
  const [remarks, setRemarks] = useState(item.result?.remarks || '');
  const [busy, setBusy] = useState(false);

  async function save(event) {
    event.preventDefault();

    if (!value.trim()) return toast.error('Enter the result value.');

    setBusy(true);

    try {
      const res = await api(`/lab/items/${item.id}/result`, { method: 'POST', body: { value: value.trim(), flag, remarks: remarks.trim() } });

      toast.success(res.message);
      onSaved(res.data);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="hms-inline-form">
      <Field label={`Result${item.test.unit ? ` (${item.test.unit})` : ''}`}><input value={value} onChange={event => setValue(event.target.value)} /></Field>
      <Field label="Flag"><select value={flag} onChange={event => setFlag(event.target.value)}>{FLAGS.map(f => <option key={f} value={f}>{titleCase(f)}</option>)}</select></Field>
      <Field label="Remarks"><input value={remarks} onChange={event => setRemarks(event.target.value)} /></Field>
      <button type="submit" className="hms-btn small primary" disabled={busy}>{busy ? 'Saving…' : item.result ? 'Update result' : 'Save result'}</button>
    </form>
  );
}

function OrderDetail({ order: initial, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast, confirm } = useFeedback();
  const [order, setOrder] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);

  async function run(action) {
    setBusy(true);

    try {
      const res = await action();

      if (res?.data) setOrder(res.data);
      if (res?.message) toast.success(res.message);
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    const ok = await confirm({ title: 'Cancel lab order', message: `Cancel ${order.orderNumber}? This cannot be undone.`, confirmLabel: 'Cancel order', danger: true });

    if (ok) run(() => api(`/lab/orders/${order.id}/cancel`, { method: 'POST' }).then(res => ({ ...res, data: { ...order, status: 'CANCELLED', items: order.items.map(item => ({ ...item, status: 'CANCELLED' })) } })));
  }

  const canProcess = can('lab:process');

  return (
    <Modal title={`Lab order ${order.orderNumber}`} onClose={onClose} size="large">
      <dl className="hms-details">
        <div><dt>Patient</dt><dd>{fullName(order.patient)} · {order.patient.uhid}</dd></div>
        <div><dt>Ordered</dt><dd>{formatDateTime(order.orderedAt)}</dd></div>
        <div><dt>Ordered by</dt><dd>{order.orderedBy || '—'}</dd></div>
        <div><dt>Priority</dt><dd><Badge value={order.priority} /></dd></div>
        <div><dt>Status</dt><dd><Badge value={order.status} /></dd></div>
        {order.samples[0] && <div><dt>Sample barcode</dt><dd>{order.samples[0].barcode}</dd></div>}
      </dl>

      {order.items.map(item => (
        <div key={item.id} className="hms-panel" style={{ marginTop: 14, marginBottom: 0 }}>
          <div className="hms-panel-body">
            <div className="hms-panel-head" style={{ padding: 0 }}>
              <div><strong>{item.test.name}</strong> <span className="hms-muted">{item.test.code}</span></div>
              <div className="hms-page-actions"><Badge value={item.status} />{item.result && <Badge value={item.result.verified ? 'VERIFIED' : item.result.flag} label={item.result.verified ? 'verified' : `${item.result.flag.toLowerCase()} · unverified`} />}</div>
            </div>

            {item.result && (
              <p style={{ margin: '10px 0 0' }}>
                Result: <strong>{item.result.value} {item.result.unit || ''}</strong>
                {item.result.referenceRange && <span className="hms-muted"> (reference {item.result.referenceRange})</span>}
                {item.result.remarks && <><br /><span className="hms-muted">{item.result.remarks}</span></>}
              </p>
            )}

            {canProcess && ['SAMPLE_COLLECTED', 'COMPLETED'].includes(item.status) && !item.result?.verified && order.status !== 'CANCELLED' && (
              <div style={{ marginTop: 12 }}><ResultForm item={item} onSaved={data => { setOrder(data); onChanged(); }} /></div>
            )}

            {can('lab:verify') && item.result && !item.result.verified && (
              <div style={{ marginTop: 10 }}>
                <button type="button" className="hms-btn small ghost" disabled={busy} onClick={() => run(() => api(`/lab/items/${item.id}/verify`, { method: 'POST' }))}>Verify result</button>
              </div>
            )}
          </div>
        </div>
      ))}

      <div className="hms-modal-actions">
        {order.items.some(item => item.result) && <button type="button" className="hms-btn ghost" onClick={() => setPrinting(true)}>Print report</button>}
        {can('lab:order') && ['ORDERED', 'SAMPLE_COLLECTED'].includes(order.status) && !order.items.some(item => item.result) && (
          <button type="button" className="hms-btn danger-ghost" disabled={busy} onClick={cancel}>Cancel order</button>
        )}
        {canProcess && order.status === 'ORDERED' && (
          <button type="button" className="hms-btn primary" disabled={busy} onClick={() => run(() => api(`/lab/orders/${order.id}/collect-sample`, { method: 'POST', body: {} }))}>Mark sample collected</button>
        )}
      </div>
      {printing && <LabReportSheet order={order} onClose={() => setPrinting(false)} />}
    </Modal>
  );
}

export function LabOrdersTable({ rows, onOpen }) {
  return (
    <div className="hms-table-wrap">
      <table className="hms-table">
        <thead><tr><th>Order</th><th>Ordered</th><th>Patient</th><th>Tests</th><th>Priority</th><th>Status</th><th /></tr></thead>
        <tbody>
          {rows.map(order => (
            <tr key={order.id}>
              <td><button type="button" className="hms-link" onClick={() => onOpen(order)}>{order.orderNumber}</button></td>
              <td>{formatDateTime(order.orderedAt)}</td>
              <td>{fullName(order.patient)}<br /><small className="hms-muted">{order.patient.uhid}</small></td>
              <td>{order.items.map(item => item.test.name).join(', ')}</td>
              <td><Badge value={order.priority} /></td>
              <td><Badge value={order.status} /></td>
              <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => onOpen(order)}>Open</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export { OrderDetail as LabOrderDetail };

function OrdersTab() {
  const { can } = useAuth();
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [creating, setCreating] = useState(false);

  const summary = useAsync(() => api('/lab/summary').then(res => res.data), []);
  const list = useAsync(() => api('/lab/orders', { params: { page, limit: 12, status, priority } }), [page, status, priority]);
  const rows = list.data?.data || [];
  const refresh = () => { list.reload(); summary.reload(); };

  return (
    <>
      <div className="hms-stats">
        <StatCard label="Tests in catalogue" value={summary.data?.totalTests ?? 0} loading={summary.loading && !summary.data} />
        <StatCard label="Pending orders" value={summary.data?.pendingOrders ?? 0} hint={`${summary.data?.ordered ?? 0} awaiting sample · ${summary.data?.inProcessing ?? 0} processing`} tone={summary.data?.pendingOrders ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
        <StatCard label="Completed orders" value={summary.data?.completed ?? 0} tone="success" loading={summary.loading && !summary.data} />
        <StatCard label="Verified reports" value={summary.data?.verifiedReports ?? 0} tone="success" loading={summary.loading && !summary.data} />
      </div>

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
              <option value="">All statuses</option>{STATUSES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            <select className="hms-input" style={{ width: 'auto' }} value={priority} onChange={event => { setPriority(event.target.value); setPage(1); }} aria-label="Filter by priority">
              <option value="">All priorities</option>{PRIORITIES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            {can('lab:order') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ New lab order</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState title="No lab orders" hint="Orders placed by doctors appear here." />
        ) : <LabOrdersTable rows={rows} onOpen={setDetail} />}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {detail && <OrderDetail order={detail} onClose={() => { setDetail(null); refresh(); }} onChanged={refresh} />}
      {creating && <LabOrderModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); refresh(); }} />}
    </>
  );
}

function TestModal({ onClose, onSaved }) {
  const { toast } = useFeedback();
  const categories = useAsync(() => api('/lab/categories').then(res => res.data), []);
  const [form, setForm] = useState({ code: '', name: '', categoryId: '', price: '0', sampleType: '', unit: '', referenceRange: '', turnaroundHours: '24' });
  const [newCategory, setNewCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function addCategory() {
    if (!newCategory.trim()) return;

    try {
      const res = await api('/lab/categories', { method: 'POST', body: { name: newCategory.trim() } });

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

    if (!form.code.trim() || !form.name.trim()) return setError('Code and name are required.');
    if (!form.categoryId) return setError('Choose or add a category.');

    setBusy(true);

    try {
      const res = await api('/lab/tests', {
        method: 'POST',
        body: { ...form, code: form.code.trim(), name: form.name.trim(), price: Number(form.price || 0), turnaroundHours: Number(form.turnaroundHours || 24) }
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
    <Modal title="Add lab test" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          <Field label="Code *"><input value={form.code} onChange={set('code')} placeholder="CBC" /></Field>
          <Field label="Name *"><input value={form.name} onChange={set('name')} /></Field>
          <Field label="Category *">
            <select value={form.categoryId} onChange={set('categoryId')}>
              <option value="">Select</option>
              {(categories.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="New category">
            <div className="hms-inline-form"><input value={newCategory} onChange={event => setNewCategory(event.target.value)} /><button type="button" className="hms-btn small ghost" onClick={addCategory}>Add</button></div>
          </Field>
          <Field label="Price"><input type="number" min="0" step="0.01" value={form.price} onChange={set('price')} /></Field>
          <Field label="Sample type"><input value={form.sampleType} onChange={set('sampleType')} placeholder="Blood" /></Field>
          <Field label="Unit"><input value={form.unit} onChange={set('unit')} placeholder="g/dL" /></Field>
          <Field label="Reference range"><input value={form.referenceRange} onChange={set('referenceRange')} placeholder="12 – 16" /></Field>
          <Field label="Turnaround (hours)"><input type="number" min="1" value={form.turnaroundHours} onChange={set('turnaroundHours')} /></Field>
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Add test'}</button>
        </div>
      </form>
    </Modal>
  );
}

function CatalogueTab() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const query = useDebounced(search);
  const list = useAsync(() => api('/lab/tests', { params: { search: query } }).then(res => res.data), [query]);
  const rows = list.data || [];

  return (
    <>
      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={setSearch} placeholder="Search tests by name or code" />
            {can('lab:process') && <button type="button" className="hms-btn primary" onClick={() => setAdding(true)}>+ Add test</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState title={query ? 'No tests match' : 'The test catalogue is empty'} hint={can('lab:process') && !query ? 'Add the tests your laboratory performs.' : undefined} />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>Code</th><th>Test</th><th>Category</th><th>Sample</th><th>Reference</th><th>TAT</th><th className="num">Price</th></tr></thead>
              <tbody>
                {rows.map(item => (
                  <tr key={item.id}>
                    <td>{item.code}</td><td>{item.name}</td><td>{item.category.name}</td><td>{item.sampleType || '—'}</td>
                    <td>{item.referenceRange ? `${item.referenceRange} ${item.unit || ''}` : '—'}</td><td>{item.turnaroundHours} h</td>
                    <td className="num">{formatMoney(item.price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hms-count">{rows.length} test{rows.length === 1 ? '' : 's'}</p>
      </Panel>
      {adding && <TestModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); list.reload(); }} />}
    </>
  );
}

export default function Laboratory() {
  const [tab, setTab] = useState('orders');

  return (
    <>
      <PageHeader title="Laboratory" subtitle="Test requests, sample collection, results and verification" />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'orders', label: 'Lab orders' }, { value: 'catalogue', label: 'Test catalogue' }]} />
      {tab === 'orders' ? <OrdersTab /> : <CatalogueTab />}
    </>
  );
}
