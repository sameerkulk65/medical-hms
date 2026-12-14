import { useEffect, useRef, useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import { InvoiceSheet, LabReportSheet } from '../components/RecordSheets';
import { usePrintedDocs } from '../utils/printedDocs';

const STATUSES = ['ORDERED', 'SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED', 'CANCELLED'];
const PRIORITIES = ['ROUTINE', 'URGENT', 'STAT'];
const FLAGS = ['NORMAL', 'LOW', 'HIGH', 'CRITICAL'];

function canAccessLabBilling(can) {
  return can('lab:process') || can('billing:read') || can('billing:create');
}

function canCreateLabBilling(can) {
  return can('lab:process') || can('billing:create');
}

export function LabOrderModal({ patient: presetPatient, initialSelected = [], onClose, onSaved }) {
  const { can } = useAuth();
  const canSeeBilling = canAccessLabBilling(can);
  const canGenerateBilling = canCreateLabBilling(can);
  const { toast } = useFeedback();
  const tests = useAsync(() => api('/lab/tests').then(res => res.data), []);
  const [patient, setPatient] = useState(presetPatient || null);
  const [priority, setPriority] = useState('ROUTINE');
  const [selected, setSelected] = useState(initialSelected);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const visible = (tests.data || []).filter(item => `${item.name} ${item.code}`.toLowerCase().includes(filter.toLowerCase()));
  const total = (tests.data || []).filter(item => selected.includes(item.id)).reduce((sum, item) => sum + Number(item.price), 0);
  const toggle = id => setSelected(list => (list.includes(id) ? list.filter(item => item !== id) : [...list, id]));

  async function submit(event, createInvoice = false) {
    event?.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (selected.length === 0) return setError('Select at least one test.');

    setBusy(true);

    try {
      const res = await api('/lab/orders', { method: 'POST', body: { patientId: patient.id, priority, testIds: selected } });
      let createdInvoice = null;

      if (createInvoice && res.data?.id && total > 0) {
        const invRes = await api(`/lab/orders/${res.data.id}/invoice`, { method: 'POST', body: {} });
        createdInvoice = invRes.data?.invoice || null;
        toast.success(invRes.message || 'Lab order created and invoice generated.');
      } else {
        toast.success(res.message);
      }

      onSaved(createdInvoice);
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

        <h4 style={{ margin: '16px 0 8px' }}>
          {canSeeBilling ? `Tests (${selected.length} selected · ${formatMoney(total)})` : `Tests (${selected.length} selected)`}
        </h4>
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
                    {canSeeBilling && <td className="num">{formatMoney(item.price)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          {canGenerateBilling && total > 0 && (
            <button type="button" className="hms-btn ghost" disabled={busy} onClick={() => submit(null, true)}>
              {busy ? 'Working…' : 'Create order & invoice'}
            </button>
          )}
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

function sampleBadge(order) {
  if (order.status === 'CANCELLED') return { tone: 'CANCELLED', label: 'Cancelled' };
  if (order.sampleStatus === 'COLLECTED' || order.samples?.length > 0 || ['SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED'].includes(order.status)) {
    return { tone: 'SAMPLE_COLLECTED', label: 'Sample collected' };
  }
  return { tone: 'ORDERED', label: 'Awaiting sample' };
}

function reportBadge(order, nowMs) {
  if (order.status === 'CANCELLED') return { tone: 'CANCELLED', label: 'Cancelled', pending: false };
  if (order.reportStatus === 'VERIFIED') return { tone: 'VERIFIED', label: 'Verified report', pending: false };
  if (order.reportStatus === 'AVAILABLE') return { tone: 'COMPLETED', label: 'Report available', pending: false };

  const collectedAt = order.sampleCollectedAt || order.samples?.[0]?.collectedAt;
  const readyAtMs = order.reportReadyAt
    ? new Date(order.reportReadyAt).getTime()
    : collectedAt
      ? new Date(collectedAt).getTime() + 30 * 60 * 1000
      : null;

  if (readyAtMs && nowMs < readyAtMs && order.status !== 'COMPLETED') {
    const mins = Math.max(1, Math.ceil((readyAtMs - nowMs) / 60000));
    return { tone: 'IN_PROCESSING', label: `Processing (${mins} min left)`, pending: true, expired: false };
  }

  if (order.reportStatus === 'READY' || order.status === 'COMPLETED' || (readyAtMs && nowMs >= readyAtMs)) {
    return { tone: 'COMPLETED', label: 'Report ready', pending: false, expired: Boolean(readyAtMs && order.status !== 'COMPLETED') };
  }

  return { tone: 'NEUTRAL', label: 'Awaiting sample', pending: false };
}

function OrderDetail({ order: initial, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast, confirm } = useFeedback();
  const [order, setOrder] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [invoiceDoc, setInvoiceDoc] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const rep = reportBadge(order, nowMs);
  const smp = sampleBadge(order);

  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    onChangedRef.current = onChanged;
  });

  useEffect(() => {
    if (!rep.pending && !rep.expired) return undefined;

    if (rep.expired) {
      api(`/lab/orders/${order.id}`)
        .then(res => {
          if (res.data) setOrder(res.data);
          onChangedRef.current?.();
        })
        .catch(() => {});
      return undefined;
    }

    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 30000);

    return () => clearInterval(timer);
  }, [order.id, rep.pending, rep.expired]);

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

  async function generateInvoice(itemId) {
    setBusy(true);

    try {
      const res = await api(`/lab/orders/${order.id}/invoice`, { method: 'POST', body: itemId ? { itemId } : {} });

      if (res.data?.order) setOrder(res.data.order);
      if (res.data?.invoice) setInvoiceDoc(res.data.invoice);
      toast.success(res.message || 'Invoice generated.');
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  async function viewInvoice(invoiceId) {
    setBusy(true);

    try {
      const res = await api(`/lab/invoices/${invoiceId}`);
      setInvoiceDoc(res.data);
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
  const canSeeBilling = canAccessLabBilling(can);
  const canInvoice = canProcess || can('billing:create');
  const { isPrinted } = usePrintedDocs([`lab:${order.id}`, ...(canSeeBilling && order.invoice ? [`invoice:${order.invoice.id}`] : [])]);
  const reportPrinted = isPrinted(`lab:${order.id}`);
  const invoicePrinted = canSeeBilling && order.invoice ? isPrinted(`invoice:${order.invoice.id}`) : false;

  return (
    <Modal title={`Lab order ${order.orderNumber}`} onClose={onClose} size="large">
      <dl className="hms-details">
        <div><dt>Patient</dt><dd>{fullName(order.patient)} · {order.patient.uhid}</dd></div>
        <div><dt>Ordered</dt><dd>{formatDateTime(order.orderedAt)}</dd></div>
        <div><dt>Ordered by</dt><dd>{order.orderedBy || '—'}</dd></div>
        <div><dt>Priority</dt><dd><Badge value={order.priority} /></dd></div>
        <div><dt>Sample status</dt><dd><Badge value={smp.tone} label={smp.label} />{order.sampleCollectedAt && <><br /><small className="hms-muted">{formatDateTime(order.sampleCollectedAt)}</small></>}</dd></div>
        <div><dt>Report status</dt><dd><Badge value={rep.tone} label={rep.label} />{order.reportReadyAt && <><br /><small className="hms-muted">{rep.pending ? `Ready at ${formatDateTime(order.reportReadyAt)}` : `Ready since ${formatDateTime(order.reportReadyAt)}`}</small></>}</dd></div>
        {canSeeBilling && <div><dt>Order amount</dt><dd>{formatMoney(order.totalAmount)}</dd></div>}
        {order.samples[0] && <div><dt>Sample barcode</dt><dd>{order.samples[0].barcode}</dd></div>}
      </dl>

      {order.items.map(item => (
        <div key={item.id} className="hms-panel" style={{ marginTop: 14, marginBottom: 0 }}>
          <div className="hms-panel-body">
            <div className="hms-panel-head" style={{ padding: 0, gap: 8, flexWrap: 'wrap' }}>
              <div>
                <strong>{item.test.name}</strong>{' '}
                <span className="hms-muted">
                  {item.test.code}
                  {canSeeBilling && item.price !== null ? ` · ${formatMoney(item.price)}` : ''}
                </span>
              </div>
              <div className="hms-page-actions">
                <Badge value={item.status} />
                {item.result && <Badge value={item.result.verified ? 'VERIFIED' : item.result.flag} label={item.result.verified ? 'verified' : `${item.result.flag.toLowerCase()} · unverified`} />}
                {canSeeBilling && (item.invoice ? (
                  <button type="button" className="hms-btn small ghost" disabled={busy} onClick={() => viewInvoice(item.invoice.id)}>
                    View {item.invoice.invoiceNumber}
                  </button>
                ) : order.status !== 'CANCELLED' && item.status !== 'CANCELLED' && Number(item.price) > 0 && (
                  <Badge value="NEUTRAL" label="Unbilled" />
                ))}
              </div>
            </div>

            {item.result && (
              <p style={{ margin: '10px 0 0' }}>
                Result: <strong>{item.result.value} {item.result.unit || ''}</strong>
                {item.result.referenceRange && <span className="hms-muted"> (reference {item.result.referenceRange})</span>}
                {item.result.remarks && <><br /><span className="hms-muted">{item.result.remarks}</span></>}
              </p>
            )}

            {canProcess && ['SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED'].includes(item.status) && !item.result?.verified && order.status !== 'CANCELLED' && (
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
        {canInvoice && order.status !== 'CANCELLED' && order.unbilledCount > 0 && (
          <button type="button" className="hms-btn primary" disabled={busy} onClick={() => generateInvoice()}>
            Generate invoice ({formatMoney(order.unbilledAmount)})
          </button>
        )}
        {canSeeBilling && order.invoice && order.unbilledCount === 0 && (
          <button type="button" className="hms-btn ghost" disabled={busy} onClick={() => viewInvoice(order.invoice.id)}>
            {invoicePrinted ? `Print invoice (${order.invoice.invoiceNumber} · Printed)` : `Print invoice (${order.invoice.invoiceNumber})`}
          </button>
        )}
        {order.items.some(item => item.result) && (
          <button type="button" className={canSeeBilling || canProcess ? 'hms-btn ghost' : 'hms-btn primary'} onClick={() => setPrinting(true)}>
            {reportPrinted ? 'Print report (Printed)' : 'Print report'}
          </button>
        )}
        {can('lab:order') && ['ORDERED', 'SAMPLE_COLLECTED'].includes(order.status) && !order.items.some(item => item.result) && (
          <button type="button" className="hms-btn danger-ghost" disabled={busy} onClick={cancel}>Cancel order</button>
        )}
        {canProcess && order.status === 'ORDERED' && (
          <button type="button" className="hms-btn primary" disabled={busy} onClick={() => run(() => api(`/lab/orders/${order.id}/collect-sample`, { method: 'POST', body: {} }))}>Mark sample collected</button>
        )}
      </div>
      {printing && <LabReportSheet order={order} onClose={() => setPrinting(false)} />}
      {canSeeBilling && invoiceDoc && <InvoiceSheet invoice={invoiceDoc} onClose={() => setInvoiceDoc(null)} />}
    </Modal>
  );
}

export function LabOrdersTable({ rows, onOpen, nowMs: propNow }) {
  const { can } = useAuth();
  const canSeeBilling = canAccessLabBilling(can);
  const [reportOrder, setReportOrder] = useState(null);
  const [localNow, setLocalNow] = useState(() => Date.now());
  const nowMs = propNow ?? localNow;

  useEffect(() => {
    if (propNow !== undefined) return undefined;
    const hasPendingTimer = rows.some(order => order.reportStatus === 'PENDING_TIMER');
    if (!hasPendingTimer) return undefined;

    const timer = setInterval(() => setLocalNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [propNow, rows]);

  return (
    <>
      <div className="hms-table-wrap">
        <table className="hms-table">
          <thead>
            <tr>
              <th>Order</th>
              <th>Ordered</th>
              <th>Patient</th>
              <th>Tests</th>
              {canSeeBilling && <th className="num">Amount</th>}
              <th>Sample status</th>
              <th>Report status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(order => {
              const smp = sampleBadge(order);
              const rep = reportBadge(order, nowMs);
              const hasReportResults = order.items.some(item => item.result);

              return (
                <tr key={order.id}>
                  <td><button type="button" className="hms-link" onClick={() => onOpen(order)}>{order.orderNumber}</button><br /><small className="hms-muted">{titleCase(order.priority)}</small></td>
                  <td>{formatDateTime(order.orderedAt)}</td>
                  <td>{fullName(order.patient)}<br /><small className="hms-muted">{order.patient.uhid}</small></td>
                  <td>{order.items.map(item => item.test.name).join(', ')}</td>
                  {canSeeBilling && (
                    <td className="num">
                      {formatMoney(order.totalAmount)}
                      {order.invoice && <><br /><small className="hms-muted">{order.invoice.invoiceNumber}</small></>}
                    </td>
                  )}
                  <td>
                    <Badge value={smp.tone} label={smp.label} />
                    {order.sampleCollectedAt && <><br /><small className="hms-muted">{formatDateTime(order.sampleCollectedAt)}</small></>}
                  </td>
                  <td>
                    <Badge value={rep.tone} label={rep.label} />
                  </td>
                  <td className="actions">
                    {hasReportResults && (
                      <>
                        <button type="button" className="hms-btn small primary" onClick={() => setReportOrder(order)}>View report</button>{' '}
                      </>
                    )}
                    <button type="button" className="hms-btn small ghost" onClick={() => onOpen(order)}>Open</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {reportOrder && <LabReportSheet order={reportOrder} onClose={() => setReportOrder(null)} />}
    </>
  );
}

export { OrderDetail as LabOrderDetail };

function OrdersTab({ reportsOnly = false }) {
  const { can } = useAuth();
  const canSeeBilling = canAccessLabBilling(can);
  const [status, setStatus] = useState(reportsOnly ? 'COMPLETED' : '');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [creating, setCreating] = useState(false);
  const [createdInvoice, setCreatedInvoice] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeStatus = reportsOnly ? 'COMPLETED' : status;
  const summary = useAsync(() => api('/lab/summary').then(res => res.data), []);
  const list = useAsync(() => api('/lab/orders', { params: { page, limit: 12, status: activeStatus, priority } }), [page, activeStatus, priority]);
  const allRows = list.data?.data || [];
  const rows = reportsOnly
    ? allRows.filter(order => order.items.some(item => item.result) || ['READY', 'AVAILABLE', 'VERIFIED'].includes(order.reportStatus))
    : allRows;
  const refresh = () => { list.reload(); summary.reload(); };

  useEffect(() => {
    const hasPending = rows.some(order => order.reportStatus === 'PENDING_TIMER');
    if (!hasPending) return undefined;

    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);

      const becameReady = rows.some(order => {
        if (order.reportStatus !== 'PENDING_TIMER' || !order.reportReadyAt) return false;
        return current >= new Date(order.reportReadyAt).getTime();
      });

      if (becameReady) {
        list.reload();
        summary.reload();
      }
    }, 30000);

    return () => clearInterval(timer);
  }, [rows, list, summary]);

  return (
    <>
      {!reportsOnly && (
        <div className="hms-stats">
          <StatCard label="Tests in catalogue" value={summary.data?.totalTests ?? 0} loading={summary.loading && !summary.data} />
          <StatCard label="Pending orders" value={summary.data?.pendingOrders ?? 0} hint={`${summary.data?.ordered ?? 0} awaiting sample · ${summary.data?.inProcessing ?? 0} processing`} tone={summary.data?.pendingOrders ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
          <StatCard label="Completed orders" value={summary.data?.completed ?? 0} tone="success" loading={summary.loading && !summary.data} />
          <StatCard label="Verified reports" value={summary.data?.verifiedReports ?? 0} tone="success" loading={summary.loading && !summary.data} />
          {canSeeBilling && summary.data?.revenueToday != null && (
            <StatCard
              label="Lab revenue today"
              value={formatMoney(summary.data?.revenueToday)}
              hint={`${summary.data?.invoicedTodayCount ?? 0} billed test${(summary.data?.invoicedTodayCount ?? 0) === 1 ? '' : 's'} today`}
              tone="success"
              loading={summary.loading && !summary.data}
            />
          )}
        </div>
      )}

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            {!reportsOnly && (
              <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
                <option value="">All statuses</option>{STATUSES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
              </select>
            )}
            <select className="hms-input" style={{ width: 'auto' }} value={priority} onChange={event => { setPriority(event.target.value); setPage(1); }} aria-label="Filter by priority">
              <option value="">All priorities</option>{PRIORITIES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            {!reportsOnly && can('lab:order') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ New lab order</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState
            title={reportsOnly ? 'No laboratory reports ready yet' : 'No lab orders'}
            hint={reportsOnly ? 'Generated and verified test reports appear here automatically.' : 'Orders placed by doctors appear here.'}
          />
        ) : <LabOrdersTable rows={rows} nowMs={nowMs} onOpen={setDetail} />}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {detail && <OrderDetail order={detail} onClose={() => { setDetail(null); refresh(); }} onChanged={refresh} />}
      {creating && (
        <LabOrderModal
          onClose={() => setCreating(false)}
          onSaved={invoice => {
            setCreating(false);
            refresh();
            if (canSeeBilling && invoice) setCreatedInvoice(invoice);
          }}
        />
      )}
      {canSeeBilling && createdInvoice && <InvoiceSheet invoice={createdInvoice} onClose={() => setCreatedInvoice(null)} />}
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
  const [selectedIds, setSelectedIds] = useState([]);
  const [orderingTests, setOrderingTests] = useState(null);
  const [invoiceDoc, setInvoiceDoc] = useState(null);
  const query = useDebounced(search);
  const list = useAsync(() => api('/lab/tests', { params: { search: query } }).then(res => res.data), [query]);
  const rows = list.data || [];
  const canOrderTests = can('lab:order');
  const canSeeBilling = canAccessLabBilling(can);
  const canGenerateBilling = canCreateLabBilling(can);
  const toggleSelected = id => setSelectedIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  const selectedTotal = rows.filter(item => selectedIds.includes(item.id)).reduce((sum, item) => sum + Number(item.price || 0), 0);

  return (
    <>
      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={setSearch} placeholder="Search tests by name or code" />
            {canOrderTests && selectedIds.length > 0 && (
              <button type="button" className="hms-btn primary" onClick={() => setOrderingTests(selectedIds)}>
                {canGenerateBilling
                  ? `Order & generate single invoice (${selectedIds.length} test${selectedIds.length === 1 ? '' : 's'} · ${formatMoney(selectedTotal)})`
                  : `Order selected tests (${selectedIds.length} test${selectedIds.length === 1 ? '' : 's'})`}
              </button>
            )}
            {can('lab:process') && <button type="button" className="hms-btn ghost" onClick={() => setAdding(true)}>+ Add test</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState title={query ? 'No tests match' : 'The test catalogue is empty'} hint={can('lab:process') && !query ? 'Add the tests your laboratory performs.' : undefined} />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr>{canOrderTests && <th style={{ width: 38 }} />}<th>Code</th><th>Test</th><th>Category</th><th>Sample</th><th>Reference</th><th>TAT</th>{canSeeBilling && <th className="num">Price</th>}{canOrderTests && <th />}</tr></thead>
              <tbody>
                {rows.map(item => (
                  <tr key={item.id}>
                    {canOrderTests && (
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(item.id)}
                          onChange={() => toggleSelected(item.id)}
                          aria-label={`Select ${item.name}`}
                        />
                      </td>
                    )}
                    <td>{item.code}</td>
                    <td>
                      {canOrderTests ? (
                        <button
                          type="button"
                          className="hms-link"
                          onClick={() => setOrderingTests(selectedIds.includes(item.id) ? selectedIds : [...selectedIds, item.id])}
                        >
                          {item.name}
                        </button>
                      ) : item.name}
                    </td>
                    <td>{item.category.name}</td><td>{item.sampleType || '—'}</td>
                    <td>{item.referenceRange ? `${item.referenceRange} ${item.unit || ''}` : '—'}</td><td>{item.turnaroundHours} h</td>
                    {canSeeBilling && <td className="num">{formatMoney(item.price)}</td>}
                    {canOrderTests && (
                      <td className="actions">
                        <button
                          type="button"
                          className="hms-btn small ghost"
                          onClick={() => setOrderingTests(selectedIds.includes(item.id) ? selectedIds : [...selectedIds, item.id])}
                        >
                          {canGenerateBilling ? 'Order / invoice' : 'Order test'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hms-count">{rows.length} test{rows.length === 1 ? '' : 's'}</p>
      </Panel>
      {adding && <TestModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); list.reload(); }} />}
      {orderingTests && (
        <LabOrderModal
          initialSelected={orderingTests}
          onClose={() => setOrderingTests(null)}
          onSaved={invoice => {
            setOrderingTests(null);
            setSelectedIds([]);
            if (canSeeBilling && invoice) setInvoiceDoc(invoice);
          }}
        />
      )}
      {canSeeBilling && invoiceDoc && <InvoiceSheet invoice={invoiceDoc} onClose={() => setInvoiceDoc(null)} />}
    </>
  );
}

export default function Laboratory() {
  const [tab, setTab] = useState('orders');

  return (
    <>
      <PageHeader title="Laboratory" subtitle="Test requests, sample collection, results, and verification" />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'orders', label: 'Lab orders' },
          { value: 'reports', label: 'Lab reports' },
          { value: 'catalogue', label: 'Test catalogue' }
        ]}
      />
      {tab === 'orders' ? <OrdersTab key="orders" /> : tab === 'reports' ? <OrdersTab key="reports" reportsOnly /> : <CatalogueTab />}
    </>
  );
}
