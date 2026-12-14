import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import { PrescriptionSheet } from '../components/RecordSheets';
import { usePrintedDocs } from '../utils/printedDocs';

const FORMS = ['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'OINTMENT', 'DROPS', 'INHALER', 'IV_FLUID', 'OTHER'];
const PACK_UNITS = ['Strip', 'Bundle', 'Box', 'Carton', 'Pack', 'Unit'];
// The four categories the hospital starts with. Missing ones are offered as one-click buttons in the medicine form;
// nothing is created until someone presses a button.
const DEFAULT_CATEGORIES = ['General Medicines', 'Surgical Medicines and Supplies', 'Cardiac Medicines', 'Diabetes Medicines'];
const RX_STATUS = ['ISSUED', 'PARTIALLY_DISPENSED', 'DISPENSED', 'CANCELLED'];

const medicineLabel = item => [item.name, item.strength, titleCase(item.form)].filter(Boolean).join(' · ');

function defaultPackUnitForForm(form) {
  if (form === 'TABLET' || form === 'CAPSULE') return 'Strip';
  if (['SYRUP', 'DROPS', 'INJECTION', 'IV_FLUID'].includes(form)) return 'Box';
  return 'Pack';
}

function packPresetsForForm(form) {
  if (form === 'TABLET' || form === 'CAPSULE') return [1, 10, 15, 20, 30];
  if (['SYRUP', 'DROPS', 'INJECTION', 'IV_FLUID'].includes(form)) return [1, 6, 10, 12, 24];
  return [1, 5, 10, 12, 20];
}

function pluralizeUnit(unit, count = 2) {
  const lower = String(unit || 'bundle').toLowerCase();

  if (count === 1) return lower;

  return `${lower}${/(?:s|x|z|ch|sh)$/.test(lower) ? 'es' : 's'}`;
}

function formatPackSummary(stock, packSize, packUnit) {
  const size = Math.max(1, Number(packSize) || 1);
  const qty = Number(stock) || 0;
  if (size <= 1) return null;
  const full = Math.floor(qty / size);
  const loose = qty % size;
  const plural = pluralizeUnit(packUnit || 'Bundle', full);
  return loose > 0 ? `${full} ${plural} × ${size} + ${loose} loose` : `${full} ${plural} × ${size}`;
}

function CategoryModal({ categories, onClose, onCreated }) {
  const { toast } = useFeedback();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(preset) {
    const label = typeof preset === 'string' ? preset : name;
    if (!label.trim()) return setError('Enter a category name.');

    setError('');
    setBusy(true);

    try {
      const res = await api('/pharmacy/categories', { method: 'POST', body: { name: label.trim() } });
      toast.success(res.message || 'Category added.');
      onCreated(res.data);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const missingDefaults = DEFAULT_CATEGORIES.filter(item => !(categories || []).some(cat => cat.name === item));

  return (
    <Modal title="Add medicine category" onClose={onClose} size="small">
      <form onSubmit={event => { event.preventDefault(); save(); }} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <Field label="Category name *">
          <input value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Antibiotics, Pediatric Syrups" maxLength={80} autoFocus />
        </Field>
        {missingDefaults.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <small className="hms-muted" style={{ display: 'block', marginBottom: 6 }}>Quick add hospital categories</small>
            <div className="hms-inline-form">
              {missingDefaults.map(item => (
                <button key={item} type="button" className="hms-btn small ghost" disabled={busy} onClick={() => save(item)}>+ {item}</button>
              ))}
            </div>
          </div>
        )}
        {(categories || []).length > 0 && (
          <div style={{ marginTop: 14 }}>
            <small className="hms-muted" style={{ display: 'block', marginBottom: 6 }}>Existing categories ({categories.length})</small>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {categories.map(cat => <Badge key={cat.id} value="NEUTRAL" label={cat.name} />)}
            </div>
          </div>
        )}
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Adding…' : 'Add category'}</button>
        </div>
      </form>
    </Modal>
  );
}

function MedicineModal({ medicine, onClose, onSaved }) {
  const { toast } = useFeedback();
  const categories = useAsync(() => api('/pharmacy/categories').then(res => res.data), []);
  const initialForm = medicine?.form || 'TABLET';
  const initialPackSize = Math.max(1, Number(medicine?.packSize) || 1);
  const [form, setForm] = useState({
    name: medicine?.name || '', genericName: medicine?.genericName || '', strength: medicine?.strength || '',
    form: initialForm, categoryId: medicine?.category?.id || '', manufacturer: medicine?.manufacturer || '',
    sellingPrice: medicine ? String(medicine.sellingPrice) : '0',
    packSize: String(initialPackSize),
    packUnit: medicine?.packUnit || defaultPackUnitForForm(initialForm),
    reorderLevel: medicine?.reorderLevel ?? ''
  });
  const [priceMode, setPriceMode] = useState('UNIT');
  const [bundlePriceInput, setBundlePriceInput] = useState(() =>
    medicine ? String(Math.round(Number(medicine.sellingPrice || 0) * initialPackSize * 100) / 100) : '0'
  );
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));
  const numericPackSize = Math.max(1, Number.parseInt(form.packSize, 10) || 1);
  const unitPriceValue = priceMode === 'BUNDLE'
    ? (Number(bundlePriceInput || 0) / numericPackSize)
    : Number(form.sellingPrice || 0);
  const roundedUnitPrice = Number.isFinite(unitPriceValue) ? Math.round(unitPriceValue * 100) / 100 : 0;
  const presets = packPresetsForForm(form.form);

  function handleFormChange(event) {
    const nextForm = event.target.value;
    setForm(previous => ({
      ...previous,
      form: nextForm,
      ...(!medicine && (Number(previous.packSize) || 1) === 1 ? { packUnit: defaultPackUnitForForm(nextForm) } : {})
    }));
  }

  function handlePackSizeChange(nextSizeValue) {
    const clean = nextSizeValue === '' ? '' : String(Math.max(1, Number.parseInt(nextSizeValue, 10) || 1));
    const parsedSize = Math.max(1, Number.parseInt(clean, 10) || 1);
    setForm(previous => ({ ...previous, packSize: clean }));
    if (priceMode === 'UNIT') {
      setBundlePriceInput(String(Math.round(Number(form.sellingPrice || 0) * parsedSize * 100) / 100));
    }
    if (nextSizeValue !== '' && parsedSize === 1 && priceMode === 'BUNDLE') setPriceMode('UNIT');
  }

  function handlePriceModeSwitch(nextMode) {
    if (nextMode === 'BUNDLE') {
      setBundlePriceInput(String(Math.round(Number(form.sellingPrice || 0) * numericPackSize * 100) / 100));
    } else {
      setForm(previous => ({ ...previous, sellingPrice: String(roundedUnitPrice) }));
    }
    setPriceMode(nextMode);
  }

  async function addCategory(preset) {
    const name = typeof preset === 'string' ? preset : newCategory;

    if (!name.trim()) return;

    try {
      const res = await api('/pharmacy/categories', { method: 'POST', body: { name: name.trim() } });

      setForm(previous => ({ ...previous, categoryId: res.data.id }));
      setNewCategory('');
      setShowNewCat(false);
      categories.reload();
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.name.trim()) return setError('Medicine name is required.');
    if (!(numericPackSize >= 1)) return setError('Bundle quantity must be at least 1.');
    if (roundedUnitPrice < 0 || Number.isNaN(roundedUnitPrice)) return setError('Enter a valid selling price.');

    let resolvedCategoryId = form.categoryId || null;

    setBusy(true);

    try {
      if (!resolvedCategoryId && newCategory.trim()) {
        const catRes = await api('/pharmacy/categories', { method: 'POST', body: { name: newCategory.trim() } });
        resolvedCategoryId = catRes.data?.id || null;
      }

      const body = {
        name: form.name.trim(), genericName: form.genericName.trim(), strength: form.strength.trim(), form: form.form,
        categoryId: resolvedCategoryId, manufacturer: form.manufacturer.trim(),
        sellingPrice: roundedUnitPrice,
        packSize: numericPackSize,
        packUnit: numericPackSize === 1 ? 'Unit' : (form.packUnit || defaultPackUnitForForm(form.form)),
        reorderLevel: form.reorderLevel === '' ? null : Number(form.reorderLevel)
      };

      const res = medicine
        ? await api(`/pharmacy/medicines/${medicine.id}`, { method: 'PATCH', body })
        : await api('/pharmacy/medicines', { method: 'POST', body });

      toast.success(res.message);
      onSaved(res.data);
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
          <Field label="Strength"><input value={form.strength} onChange={set('strength')} placeholder="500 mg or 100 ml" /></Field>
          <Field label="Form"><select value={form.form} onChange={handleFormChange}>{FORMS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
          <Field label="Category">
            <select
              value={form.categoryId}
              onChange={event => {
                if (event.target.value === '__ADD_CATEGORY__') {
                  setForm(previous => ({ ...previous, categoryId: '' }));
                  setShowNewCat(true);
                  return;
                }
                setShowNewCat(false);
                set('categoryId')(event);
              }}
            >
              <option value="">None</option>
              {(categories.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              <option value="__ADD_CATEGORY__">+ Add category…</option>
            </select>
          </Field>
          <Field label="Manufacturer"><input value={form.manufacturer} onChange={set('manufacturer')} /></Field>

          {(showNewCat || DEFAULT_CATEGORIES.some(name => !(categories.data || []).some(item => item.name === name))) && (
            <Field label={showNewCat ? 'New category *' : 'Add new category'} wide>
              <div className="hms-inline-form">
                <input value={newCategory} onChange={event => setNewCategory(event.target.value)} placeholder="e.g. Antibiotics" autoFocus={showNewCat} />
                <button type="button" className="hms-btn small primary" onClick={() => addCategory()}>Add category</button>
              </div>
              {DEFAULT_CATEGORIES.filter(name => !(categories.data || []).some(item => item.name === name)).length > 0 && (
                <div className="hms-inline-form" style={{ marginTop: 6 }}>
                  {DEFAULT_CATEGORIES.filter(name => !(categories.data || []).some(item => item.name === name)).map(name => (
                    <button key={name} type="button" className="hms-btn small ghost" onClick={() => addCategory(name)}>+ {name}</button>
                  ))}
                </div>
              )}
            </Field>
          )}

          <Field label="Bundle / Pack type" hint="How supplier packs this item (e.g. Strip, Box, Bundle)">
            <select value={form.packUnit} onChange={set('packUnit')}>
              {PACK_UNITS.map(unit => <option key={unit} value={unit}>{unit}</option>)}
            </select>
          </Field>
          <Field
            label={`Qty per ${(form.packUnit || 'Bundle').toLowerCase()} *`}
            hint="Number of tablets / bottles inside 1 bundle (1 = loose single unit)"
          >
            <input type="number" min="1" max="10000" value={form.packSize} onChange={event => handlePackSizeChange(event.target.value)} />
            <div className="hms-inline-form" style={{ marginTop: 6 }}>
              {presets.map(count => (
                <button
                  key={count}
                  type="button"
                  className={`hms-btn small ${numericPackSize === count ? 'primary' : 'ghost'}`}
                  onClick={() => handlePackSizeChange(String(count))}
                >
                  {count === 1 ? '1 (Single)' : `${count} / ${(form.packUnit || 'pack').toLowerCase()}`}
                </button>
              ))}
            </div>
          </Field>

          <Field
            label={priceMode === 'BUNDLE' ? `Selling price (per ${form.packUnit || 'Bundle'})` : 'Selling price (per single unit)'}
            hint={numericPackSize > 1
              ? `Saved as ${formatMoney(roundedUnitPrice)} / unit · ${formatMoney(roundedUnitPrice * numericPackSize)} / ${(form.packUnit || 'bundle').toLowerCase()} of ${numericPackSize}`
              : undefined}
          >
            {numericPackSize > 1 && (
              <div className="hms-inline-form" style={{ marginBottom: 6 }}>
                <button type="button" className={`hms-btn small ${priceMode === 'UNIT' ? 'primary' : 'ghost'}`} onClick={() => handlePriceModeSwitch('UNIT')}>Per unit</button>
                <button type="button" className={`hms-btn small ${priceMode === 'BUNDLE' ? 'primary' : 'ghost'}`} onClick={() => handlePriceModeSwitch('BUNDLE')}>Per {form.packUnit || 'Bundle'}</button>
              </div>
            )}
            {priceMode === 'BUNDLE' ? (
              <input type="number" min="0" step="0.01" value={bundlePriceInput} onChange={event => setBundlePriceInput(event.target.value)} />
            ) : (
              <input type="number" min="0" step="0.01" value={form.sellingPrice} onChange={set('sellingPrice')} />
            )}
          </Field>

          <Field
            label="Reorder level (units)"
            hint={numericPackSize > 1 && form.reorderLevel !== '' && Number(form.reorderLevel) > 0
              ? `Low-stock alert at ${form.reorderLevel} units (~${(Number(form.reorderLevel) / numericPackSize).toFixed(1)} ${pluralizeUnit(form.packUnit || 'bundle')})`
              : 'Low-stock alert at or below this quantity'}
          >
            <input type="number" min="0" value={form.reorderLevel} onChange={set('reorderLevel')} />
          </Field>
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
  const medPackSize = Math.max(1, Number(medicine.packSize) || 1);
  const packLabel = (medicine.packUnit || defaultPackUnitForForm(medicine.form)).toLowerCase();
  const [entryMode, setEntryMode] = useState(medPackSize > 1 ? 'BUNDLE' : 'UNIT');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [bundles, setBundles] = useState('');
  const [unitsPerBundle, setUnitsPerBundle] = useState(String(medPackSize > 1 ? medPackSize : 10));
  const [quantity, setQuantity] = useState('');
  const [purchasePriceMode, setPurchasePriceMode] = useState(medPackSize > 1 ? 'BUNDLE' : 'UNIT');
  const [purchasePrice, setPurchasePrice] = useState('0');
  const [batchId, setBatchId] = useState(medicine.batches[0]?.id || '');
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const receiving = mode === 'receive';

  const parsedBundles = Number(bundles) || 0;
  const parsedPack = Math.max(1, Number(unitsPerBundle) || 1);
  const calculatedUnits = entryMode === 'BUNDLE' ? parsedBundles * parsedPack : (Number(quantity) || 0);
  const unitCostPreview = entryMode === 'BUNDLE' && purchasePriceMode === 'BUNDLE'
    ? Math.round(((Number(purchasePrice || 0) / parsedPack)) * 100) / 100
    : Number(purchasePrice || 0);

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (receiving) {
      if (!batchNumber.trim()) return setError('Batch number is required.');
      if (!expiryDate || expiryDate <= new Date().toISOString().slice(0, 10)) return setError('Expiry date must be in the future.');
      if (entryMode === 'BUNDLE') {
        if (!Number.isInteger(Number(bundles)) || Number(bundles) < 1) return setError(`Enter number of ${pluralizeUnit(packLabel)} (at least 1).`);
        if (!Number.isInteger(Number(unitsPerBundle)) || Number(unitsPerBundle) < 1) return setError('Units per bundle must be at least 1.');
      } else if (!Number.isInteger(Number(quantity)) || Number(quantity) < 1) {
        return setError('Enter a quantity of at least 1.');
      }
    } else {
      if (!batchId) return setError('Choose a batch.');
      if (!Number(change) || !Number.isInteger(Number(change))) return setError('Enter a whole number other than zero (negative to remove stock).');
      if (!reason.trim()) return setError('A reason is required for every adjustment.');
    }

    setBusy(true);

    try {
      const receivePayload = entryMode === 'BUNDLE'
        ? {
            batchNumber: batchNumber.trim(),
            expiryDate,
            bundles: Number(bundles),
            unitsPerBundle: Number(unitsPerBundle),
            ...(purchasePriceMode === 'BUNDLE'
              ? { pricePerBundle: Number(purchasePrice || 0) }
              : { purchasePrice: Number(purchasePrice || 0) })
          }
        : {
            batchNumber: batchNumber.trim(),
            expiryDate,
            quantity: Number(quantity),
            purchasePrice: Number(purchasePrice || 0)
          };

      const res = receiving
        ? await api(`/pharmacy/medicines/${medicine.id}/stock`, { method: 'POST', body: receivePayload })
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
              <Field label="Receive as" wide>
                <div className="hms-inline-form">
                  <button
                    type="button"
                    className={`hms-btn small ${entryMode === 'BUNDLE' ? 'primary' : 'ghost'}`}
                    onClick={() => { setEntryMode('BUNDLE'); setPurchasePriceMode('BUNDLE'); }}
                  >
                    By {packLabel} / bundle
                  </button>
                  <button
                    type="button"
                    className={`hms-btn small ${entryMode === 'UNIT' ? 'primary' : 'ghost'}`}
                    onClick={() => { setEntryMode('UNIT'); setPurchasePriceMode('UNIT'); }}
                  >
                    Loose units
                  </button>
                </div>
              </Field>
              <Field label="Batch number *"><input value={batchNumber} onChange={event => setBatchNumber(event.target.value)} /></Field>
              <Field label="Expiry date *"><input type="date" value={expiryDate} onChange={event => setExpiryDate(event.target.value)} /></Field>

              {entryMode === 'BUNDLE' ? (
                <>
                  <Field label={`Number of ${pluralizeUnit(packLabel)} *`}>
                    <input type="number" min="1" value={bundles} onChange={event => setBundles(event.target.value)} placeholder="e.g. 5" />
                  </Field>
                  <Field label={`Qty inside 1 ${packLabel} *`}>
                    <input type="number" min="1" max="10000" value={unitsPerBundle} onChange={event => setUnitsPerBundle(event.target.value)} />
                    <div className="hms-inline-form" style={{ marginTop: 6 }}>
                      {packPresetsForForm(medicine.form).filter(n => n > 1).map(n => (
                        <button key={n} type="button" className={`hms-btn small ${parsedPack === n ? 'primary' : 'ghost'}`} onClick={() => setUnitsPerBundle(String(n))}>{n}</button>
                      ))}
                    </div>
                  </Field>
                  <div className="hms-note" style={{ gridColumn: '1 / -1' }}>
                    Total stock to add: <strong>{calculatedUnits} units</strong> ({parsedBundles || 0} × {parsedPack})
                  </div>
                </>
              ) : (
                <Field label="Loose quantity (units) *"><input type="number" min="1" value={quantity} onChange={event => setQuantity(event.target.value)} /></Field>
              )}

              <Field
                label={entryMode === 'BUNDLE' && purchasePriceMode === 'BUNDLE' ? `Purchase price (per ${packLabel})` : 'Purchase price (per unit)'}
                hint={entryMode === 'BUNDLE' ? `Unit cost: ${formatMoney(unitCostPreview)} / unit` : undefined}
                wide
              >
                {entryMode === 'BUNDLE' && (
                  <div className="hms-inline-form" style={{ marginBottom: 6 }}>
                    <button type="button" className={`hms-btn small ${purchasePriceMode === 'BUNDLE' ? 'primary' : 'ghost'}`} onClick={() => setPurchasePriceMode('BUNDLE')}>Per {packLabel}</button>
                    <button type="button" className={`hms-btn small ${purchasePriceMode === 'UNIT' ? 'primary' : 'ghost'}`} onClick={() => setPurchasePriceMode('UNIT')}>Per unit</button>
                  </div>
                )}
                <input type="number" min="0" step="0.01" value={purchasePrice} onChange={event => setPurchasePrice(event.target.value)} />
              </Field>
            </>
          ) : (
            <>
              <Field label="Batch *" wide>
                <select value={batchId} onChange={event => setBatchId(event.target.value)}>
                  {medicine.batches.length === 0 && <option value="">No batches with stock</option>}
                  {medicine.batches.map(batch => {
                    const packText = formatPackSummary(batch.quantity, medicine.packSize, medicine.packUnit);
                    return (
                      <option key={batch.id} value={batch.id}>
                        {batch.batchNumber} · {batch.quantity} units{packText ? ` (${packText})` : ''} · exp {formatDate(batch.expiryDate)}{batch.expired ? ' (expired)' : ''}
                      </option>
                    );
                  })}
                </select>
              </Field>
              <Field label="Change *" hint="Use a negative number to remove stock"><input type="number" value={change} onChange={event => setChange(event.target.value)} /></Field>
              <Field label="Reason *"><input value={reason} onChange={event => setReason(event.target.value)} placeholder="Damaged, count correction…" /></Field>
            </>
          )}
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : receiving ? `Receive${calculatedUnits > 0 ? ` (${calculatedUnits} units)` : ''}` : 'Apply adjustment'}</button>
        </div>
      </form>
    </Modal>
  );
}

function SaleModal({ initialMedicine = null, onClose, onSaved }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const medicines = useAsync(() => api('/pharmacy/medicines', { params: { limit: 500 } }).then(res => res.data), []);
  const [linkPatient, setLinkPatient] = useState(false);
  const [patient, setPatient] = useState(null);
  const [note, setNote] = useState('');
  const [items, setItems] = useState([
    { key: 1, medicineId: initialMedicine?.id || '', saleMode: 'UNIT', qty: '1' }
  ]);
  const [nextRowKey, setNextRowKey] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const catalog = (() => {
    const loaded = medicines.data || [];
    if (initialMedicine && !loaded.some(item => item.id === initialMedicine.id)) {
      return [initialMedicine, ...loaded];
    }
    return loaded;
  })();

  const findMed = id => catalog.find(item => item.id === id) || null;
  const updateRow = (rowKey, patch) => setItems(list => list.map(row => (row.key === rowKey ? { ...row, ...patch } : row)));

  const rowMetrics = items.map(row => {
    const med = findMed(row.medicineId);
    const packSize = Math.max(1, Number(med?.packSize) || 1);
    const packLabel = (med?.packUnit || defaultPackUnitForForm(med?.form)).toLowerCase();
    const parsedQty = Number(row.qty);
    const validQty = Number.isInteger(parsedQty) && parsedQty >= 1;
    const units = validQty ? (row.saleMode === 'BUNDLE' && packSize > 1 ? parsedQty * packSize : parsedQty) : 0;
    const unitPrice = Number(med?.sellingPrice || 0);
    const lineCents = Math.round(unitPrice * 100) * units;
    return { row, med, packSize, packLabel, parsedQty, validQty, units, unitPrice, lineCents };
  });

  const totalUnits = rowMetrics.reduce((sum, entry) => sum + entry.units, 0);
  const totalCents = rowMetrics.reduce((sum, entry) => sum + entry.lineCents, 0);

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (linkPatient && !patient) return setError('Select a patient or turn off patient linking for a walk-in sale.');

    const requestedByMedicine = new Map();

    for (const [index, entry] of rowMetrics.entries()) {
      if (!entry.med) return setError(`Select a medicine for item ${index + 1}.`);
      if (!entry.validQty) return setError(`Enter a whole-number quantity of at least 1 for ${entry.med.name}.`);
      requestedByMedicine.set(entry.med.id, (requestedByMedicine.get(entry.med.id) || 0) + entry.units);
    }

    for (const [medId, needed] of requestedByMedicine.entries()) {
      const med = findMed(medId);
      if (med && needed > Number(med.stock || 0)) {
        return setError(`Not enough unexpired stock for ${med.name}: requested ${needed} units, only ${med.stock} in stock.`);
      }
    }

    setBusy(true);

    try {
      const res = await api('/pharmacy/sales', {
        method: 'POST',
        body: {
          patientId: linkPatient && patient ? patient.id : null,
          note: note.trim() || null,
          items: rowMetrics.map(entry => (
            entry.row.saleMode === 'BUNDLE' && entry.packSize > 1
              ? { medicineId: entry.med.id, bundles: entry.parsedQty }
              : { medicineId: entry.med.id, quantity: entry.parsedQty }
          ))
        }
      });

      toast.success(`${res.message} (${formatMoney(res.data?.total ?? totalCents / 100)})`);
      onSaved(res.data);
    } catch (err) {
      const shortages = err.errors?.shortages;
      setError(shortages
        ? `${err.message} Short: ${shortages.map(item => `${item.medicine} (${item.missing} short, ${item.available} available)`).join(', ')}.`
        : describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Sell / record pharmacy sale" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={medicines.error} onRetry={medicines.reload} />

        <div className="hms-form-grid" style={{ marginBottom: 14 }}>
          <Field label="Buyer / reference note" hint="Optional (e.g. Walk-in, customer name, receipt ref)">
            <input value={note} onChange={event => setNote(event.target.value)} placeholder="Walk-in counter sale" maxLength={160} />
          </Field>
          {can('patients:read') && (
            <Field label="Customer type">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={linkPatient}
                  onChange={event => {
                    setLinkPatient(event.target.checked);
                    if (!event.target.checked) setPatient(null);
                  }}
                />
                <span>Link sale to a registered patient</span>
              </label>
            </Field>
          )}
          {linkPatient && (
            <Field label="Patient *" wide>
              <PatientPicker value={patient} onSelect={setPatient} />
            </Field>
          )}
        </div>

        <h4 style={{ margin: '10px 0 8px' }}>Items sold</h4>
        {rowMetrics.map((entry, index) => {
          const { row, med, packSize, packLabel, units, lineCents } = entry;
          const hasBundle = packSize > 1;
          const overStock = med && units > Number(med.stock || 0);
          return (
            <div
              key={row.key}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: 12,
                marginBottom: 10
              }}
            >
              <div className="hms-form-grid" style={{ alignItems: 'end' }}>
                <Field label={`Medicine ${items.length > 1 ? index + 1 : ''} *`}>
                  <select
                    value={row.medicineId}
                    onChange={event => updateRow(row.key, { medicineId: event.target.value, saleMode: 'UNIT' })}
                  >
                    <option value="">{medicines.loading ? 'Loading…' : 'Select medicine'}</option>
                    {catalog.map(item => (
                      <option key={item.id} value={item.id} disabled={item.stock <= 0}>
                        {medicineLabel(item)} — {item.stock} in stock ({formatMoney(item.sellingPrice)}/unit)
                      </option>
                    ))}
                  </select>
                </Field>

                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  {hasBundle && (
                    <Field label="Sell by">
                      <select value={row.saleMode} onChange={event => updateRow(row.key, { saleMode: event.target.value })}>
                        <option value="UNIT">Single units</option>
                        <option value="BUNDLE">{titleCase(packLabel)} ({packSize}/pack)</option>
                      </select>
                    </Field>
                  )}
                  <Field label={row.saleMode === 'BUNDLE' && hasBundle ? `${titleCase(pluralizeUnit(packLabel))} *` : 'Quantity (units) *'}>
                    <input
                      type="number"
                      min="1"
                      max="100000"
                      value={row.qty}
                      onChange={event => updateRow(row.key, { qty: event.target.value })}
                    />
                  </Field>
                  <button
                    type="button"
                    className="hms-btn small danger-ghost"
                    disabled={items.length === 1}
                    onClick={() => setItems(list => list.filter(item => item.key !== row.key))}
                  >
                    Remove
                  </button>
                </div>
              </div>

              {med && (
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 8, fontSize: 12.5 }}>
                  <span className="hms-muted" style={overStock ? { color: 'var(--danger)' } : undefined}>
                    {overStock
                      ? `Requested ${units} units, but only ${med.stock} unexpired units are in stock.`
                      : `${med.stock} units in stock${hasBundle ? ` (${formatPackSummary(med.stock, packSize, med.packUnit)})` : ''} · ${formatMoney(med.sellingPrice)} / unit`}
                  </span>
                  <strong>
                    {units} {units === 1 ? 'unit' : 'units'} · {formatMoney(lineCents / 100)}
                  </strong>
                </div>
              )}
            </div>
          );
        })}

        <button
          type="button"
          className="hms-btn ghost"
          onClick={() => {
            setItems(list => [...list, { key: nextRowKey, medicineId: '', saleMode: 'UNIT', qty: '1' }]);
            setNextRowKey(value => value + 1);
          }}
        >
          + Add another item
        </button>

        <div className="hms-totals">
          <div><span>Total stock sold</span><span>{totalUnits} {totalUnits === 1 ? 'unit' : 'units'}</span></div>
          <div className="grand"><span>Total amount</span><span>{formatMoney(totalCents / 100)}</span></div>
        </div>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy || totalUnits <= 0}>
            {busy ? 'Recording…' : `Complete sale (${formatMoney(totalCents / 100)})`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function SaleDetailModal({ sale, onClose }) {
  return (
    <Modal title={`Sale ${sale.saleNumber}`} onClose={onClose} size="large">
      <dl className="hms-details">
        <div><dt>Sold at</dt><dd>{formatDateTime(sale.createdAt)}</dd></div>
        <div><dt>Customer</dt><dd>{sale.patient ? `${fullName(sale.patient)} · ${sale.patient.uhid}` : 'Walk-in customer'}</dd></div>
        <div><dt>Type</dt><dd>{sale.prescription ? `Prescription (${sale.prescription.prescriptionNumber})` : 'Direct counter sale'}</dd></div>
        <div><dt>Sold by</dt><dd>{sale.soldBy?.displayName || '—'}</dd></div>
      </dl>

      <div className="hms-table-wrap" style={{ marginTop: 16 }}>
        <table className="hms-table">
          <thead><tr><th>Medicine</th><th>Batch</th><th>Expiry</th><th className="num">Units</th><th className="num">Unit price</th><th className="num">Subtotal</th></tr></thead>
          <tbody>
            {(sale.items || []).map(item => (
              <tr key={item.id}>
                <td>{item.medicine ? medicineLabel(item.medicine) : '—'}</td>
                <td>{item.batchNumber || '—'}</td>
                <td>{item.expiryDate ? formatDate(item.expiryDate) : '—'}</td>
                <td className="num">{item.quantity}</td>
                <td className="num">{formatMoney(item.unitPrice)}</td>
                <td className="num">{formatMoney(item.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="hms-totals">
        <div><span>Total units</span><span>{sale.totalUnits}</span></div>
        <div className="grand"><span>Total</span><span>{formatMoney(sale.total)}</span></div>
      </div>

      <div className="hms-modal-actions">
        <button type="button" className="hms-btn primary" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

function MedicinesTab({ summary, onSummaryChanged }) {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const query = useDebounced(search);

  const categories = useAsync(() => api('/pharmacy/categories').then(res => res.data), []);
  const list = useAsync(() => api('/pharmacy/medicines', { params: { page, limit: 15, search: query, status, categoryId } }), [page, query, status, categoryId]);
  const rows = list.data?.data || [];
  const manage = can('pharmacy:manage');
  const dispense = can('pharmacy:dispense');
  const refresh = () => {
    setDialog(null);
    categories.reload();
    onSummaryChanged?.();
    if (page !== 1) setPage(1);
    else list.reload();
  };

  const onMedicineSaved = () => {
    setDialog(null);
    categories.reload();
    onSummaryChanged?.();
    const hadFilters = Boolean(search || status || categoryId || page !== 1);
    setSearch('');
    setStatus('');
    setCategoryId('');
    setPage(1);
    if (!hadFilters) list.reload();
  };

  return (
    <>
      <div className="hms-stats">
        <StatCard label="Active medicines" value={summary.data?.medicines ?? 0} loading={summary.loading && !summary.data} />
        <StatCard label="Low stock" value={summary.data?.lowStock ?? 0} tone={summary.data?.lowStock ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
        <StatCard label="Out of stock" value={summary.data?.outOfStock ?? 0} tone={summary.data?.outOfStock ? 'danger' : 'success'} loading={summary.loading && !summary.data} />
        <StatCard label="Expiring within 60 days" value={summary.data?.nearExpiryMedicines ?? 0} hint={`${summary.data?.nearExpiryUnits ?? 0} units · ${summary.data?.expiredUnits ?? 0} already expired`} tone={summary.data?.nearExpiryMedicines ? 'warning' : 'success'} loading={summary.loading && !summary.data} />
        <StatCard label="Stock sold today" value={`${summary.data?.unitsSoldToday ?? 0} units`} hint={`${summary.data?.salesTodayCount ?? 0} ${summary.data?.salesTodayCount === 1 ? 'sale' : 'sales'} dispensed today`} loading={summary.loading && !summary.data} />
        {summary.data?.revenueToday != null && <StatCard label="Pharmacy revenue today" value={formatMoney(summary.data?.revenueToday ?? 0)} tone="success" loading={summary.loading && !summary.data} />}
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
            <select
              className="hms-input"
              style={{ width: 'auto' }}
              value={categoryId}
              onChange={event => {
                if (event.target.value === '__ADD_CATEGORY__') {
                  setDialog({ kind: 'category' });
                  return;
                }
                setCategoryId(event.target.value);
                setPage(1);
              }}
              aria-label="Category filter"
            >
              <option value="">All categories</option>
              {(categories.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              {manage && <option value="__ADD_CATEGORY__">+ Add category…</option>}
            </select>
            {dispense && <button type="button" className="hms-btn primary" onClick={() => setDialog({ kind: 'sale' })}>+ Record sale</button>}
            {manage && <button type="button" className="hms-btn ghost" onClick={() => setDialog({ kind: 'medicine' })}>+ Add medicine</button>}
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
                {rows.map(item => {
                  const packSummary = formatPackSummary(item.stock, item.packSize, item.packUnit);
                  const hasBundle = (item.packSize || 1) > 1;
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{medicineLabel(item)}</strong>
                        {hasBundle && <> <Badge value="INFO" label={`${item.packSize} / ${(item.packUnit || 'Bundle').toLowerCase()}`} /></>}
                        {item.genericName && <><br /><small className="hms-muted">{item.genericName}</small></>}
                        {!item.isActive && <> <Badge value="INACTIVE" /></>}
                      </td>
                      <td>{item.category?.name || '—'}</td>
                      <td className="num">
                        {item.stock}
                        {packSummary && <><br /><small className="hms-muted">{packSummary}</small></>}
                        {item.expiredQuantity > 0 && <><br /><small className="hms-muted">{item.expiredQuantity} expired</small></>}
                      </td>
                      <td><Badge value={item.stockStatus} /></td>
                      <td className="num">{item.reorderLevel ?? '—'}</td>
                      <td>{item.nearestExpiry ? formatDate(item.nearestExpiry) : '—'}{item.nearExpiryQuantity > 0 && <> <Badge value="NEAR_EXPIRY" label="Near expiry" /></>}</td>
                      <td className="num">
                        {formatMoney(item.sellingPrice)}
                        {hasBundle && <><br /><small className="hms-muted">{formatMoney(item.bundleSellingPrice)} / {(item.packUnit || 'bundle').toLowerCase()}</small></>}
                      </td>
                      <td className="actions">
                        {dispense && (
                          <>
                            <button
                              type="button"
                              className="hms-btn small primary"
                              disabled={item.stock <= 0}
                              title={item.stock <= 0 ? 'Receive stock before selling' : 'Sell this medicine'}
                              onClick={() => setDialog({ kind: 'sale', item })}
                            >
                              Sell
                            </button>{' '}
                          </>
                        )}
                        {manage && (
                          <>
                            <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'receive', item })}>Receive</button>{' '}
                            <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'adjust', item })}>Adjust</button>{' '}
                            <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'medicine', item })}>Edit</button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {dialog?.kind === 'category' && (
        <CategoryModal
          categories={categories.data || []}
          onClose={() => setDialog(null)}
          onCreated={created => {
            setDialog(null);
            categories.reload();
            if (created?.id) {
              setCategoryId(created.id);
              setPage(1);
            }
          }}
        />
      )}
      {dialog?.kind === 'sale' && <SaleModal initialMedicine={dialog.item || null} onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog?.kind === 'medicine' && <MedicineModal medicine={dialog.item} onClose={() => { setDialog(null); categories.reload(); }} onSaved={onMedicineSaved} />}
      {dialog?.kind === 'receive' && <StockModal medicine={dialog.item} mode="receive" onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog?.kind === 'adjust' && <StockModal medicine={dialog.item} mode="adjust" onClose={() => setDialog(null)} onSaved={refresh} />}
    </>
  );
}

export function PrescriptionModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const medicines = useAsync(() => api('/pharmacy/medicines', { params: { limit: 500 } }).then(res => res.data), []);
  const [patient, setPatient] = useState(presetPatient || null);
  const [diagnosis, setDiagnosis] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState([{ key: 1, medicineId: '', dosage: '', frequency: '', durationDays: '5', quantity: '' }]);
  const [nextRowKey, setNextRowKey] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const update = (rowKey, field, value) => setItems(list => list.map(row => (row.key === rowKey ? { ...row, [field]: value } : row)));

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
        {items.map(row => {
          const picked = (medicines.data || []).find(item => item.id === row.medicineId);
          const packHint = picked && (picked.packSize || 1) > 1
            ? `1 ${(picked.packUnit || 'bundle').toLowerCase()} = ${picked.packSize}`
            : undefined;
          return (
            <div key={row.key} className="hms-form-grid hms-rx-row" style={{ marginBottom: 10, alignItems: 'end' }}>
              <Field label="Medicine">
                <select value={row.medicineId} onChange={event => update(row.key, 'medicineId', event.target.value)}>
                  <option value="">{medicines.loading ? 'Loading…' : 'Select'}</option>
                  {(medicines.data || []).map(item => {
                    const packText = formatPackSummary(item.stock, item.packSize, item.packUnit);
                    return (
                      <option key={item.id} value={item.id}>
                        {medicineLabel(item)} ({item.stock} in stock{packText ? ` · ${packText}` : ''})
                      </option>
                    );
                  })}
                </select>
              </Field>
              <Field label="Dosage"><input value={row.dosage} onChange={event => update(row.key, 'dosage', event.target.value)} placeholder="1 tablet" /></Field>
              <Field label="Frequency"><input value={row.frequency} onChange={event => update(row.key, 'frequency', event.target.value)} placeholder="Twice daily" /></Field>
              <Field label="Days"><input type="number" min="1" value={row.durationDays} onChange={event => update(row.key, 'durationDays', event.target.value)} /></Field>
              <Field label="Qty" hint={packHint}><input type="number" min="1" value={row.quantity} onChange={event => update(row.key, 'quantity', event.target.value)} /></Field>
              <button type="button" className="hms-btn small danger-ghost" disabled={items.length === 1} onClick={() => setItems(list => list.filter(entry => entry.key !== row.key))}>Remove</button>
            </div>
          );
        })}
        <button
          type="button"
          className="hms-btn ghost"
          onClick={() => {
            setItems(list => [...list, { key: nextRowKey, medicineId: '', dosage: '', frequency: '', durationDays: '5', quantity: '' }]);
            setNextRowKey(value => value + 1);
          }}
        >
          + Add medicine
        </button>

        <Field label="Notes" style={{ marginTop: 14 }}><textarea value={notes} onChange={event => setNotes(event.target.value)} maxLength={1000} /></Field>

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
  const { isPrinted } = usePrintedDocs([`prescription:${prescription.id}`, ...(prescription.appointmentId ? [`appointment-rx:${prescription.appointmentId}`] : [])]);
  const printed = isPrinted(`prescription:${prescription.id}`) || (prescription.appointmentId ? isPrinted(`appointment-rx:${prescription.appointmentId}`) : false);
  const open = ['ISSUED', 'PARTIALLY_DISPENSED'].includes(prescription.status);

  async function dispense(allowPartial) {
    setBusy(true);
    setError('');

    try {
      const res = await api(`/pharmacy/prescriptions/${prescription.id}/dispense`, { method: 'POST', body: { allowPartial } });
      const soldUnits = (res.data?.sale?.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
      const saleTotal = res.data?.sale?.total;

      toast.success(saleTotal !== undefined ? `${res.message} (${soldUnits} units · ${formatMoney(saleTotal)})` : res.message);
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

    setBusy(true);

    try {
      const res = await api(`/pharmacy/prescriptions/${prescription.id}/cancel`, { method: 'POST' });

      toast.success(res.message);
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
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
        <button type="button" className="hms-btn ghost" onClick={() => setPrinting(true)}>
          {printed ? 'Print prescription (Printed)' : 'Print prescription'}
        </button>
        {can('prescriptions:write') && prescription.status === 'ISSUED' && <button type="button" className="hms-btn danger-ghost" disabled={busy} onClick={cancel}>Cancel prescription</button>}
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

function PrescriptionsTab({ summary, onSummaryChanged }) {
  const { user, can } = useAuth();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [creating, setCreating] = useState(false);

  const list = useAsync(() => api('/pharmacy/prescriptions', { params: { page, limit: 12, status } }), [page, status]);
  const rows = list.data?.data || [];

  return (
    <>
      <div className="hms-stats">
        <StatCard label="Stock sold today" value={`${summary.data?.unitsSoldToday ?? 0} units`} hint={`${summary.data?.salesTodayCount ?? 0} ${summary.data?.salesTodayCount === 1 ? 'sale' : 'sales'} dispensed today`} loading={summary.loading && !summary.data} />
        {summary.data?.revenueToday != null && <StatCard label="Pharmacy revenue today" value={formatMoney(summary.data?.revenueToday ?? 0)} tone="success" loading={summary.loading && !summary.data} />}
      </div>

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
              <option value="">All prescriptions</option>
              {RX_STATUS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            {can('prescriptions:write') && Boolean(user?.employeeId) && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ New prescription</button>}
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

      {detail && <PrescriptionDetail prescription={detail} onClose={() => setDetail(null)} onChanged={() => { setDetail(null); list.reload(); onSummaryChanged?.(); }} />}
      {creating && <PrescriptionModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); list.reload(); }} />}
    </>
  );
}

function SalesTab({ summary, onSummaryChanged }) {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [todayOnly, setTodayOnly] = useState('true');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [selling, setSelling] = useState(false);
  const query = useDebounced(search);

  const list = useAsync(() => api('/pharmacy/sales', { params: { page, limit: 15, search: query, todayOnly } }), [page, query, todayOnly]);
  const rows = list.data?.data || [];
  const dispense = can('pharmacy:dispense');

  const refresh = () => {
    setSelling(false);
    onSummaryChanged?.();
    if (page !== 1) setPage(1);
    else list.reload();
  };

  return (
    <>
      <div className="hms-stats">
        <StatCard label="Stock sold today" value={`${summary.data?.unitsSoldToday ?? 0} units`} hint={`${summary.data?.salesTodayCount ?? 0} ${summary.data?.salesTodayCount === 1 ? 'sale' : 'sales'} dispensed today`} loading={summary.loading && !summary.data} />
        {summary.data?.revenueToday != null && <StatCard label="Pharmacy revenue today" value={formatMoney(summary.data?.revenueToday ?? 0)} tone="success" loading={summary.loading && !summary.data} />}
      </div>

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search sale #, medicine or patient" />
            <select className="hms-input" style={{ width: 'auto' }} value={todayOnly} onChange={event => { setTodayOnly(event.target.value); setPage(1); }} aria-label="Date range">
              <option value="true">Today&apos;s sales</option>
              <option value="false">All sales</option>
            </select>
            {dispense && <button type="button" className="hms-btn primary" onClick={() => setSelling(true)}>+ Record sale</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState
            title={query ? 'No sales match' : todayOnly === 'true' ? 'No stock sold today yet' : 'No pharmacy sales recorded yet'}
            hint={dispense ? 'Click "+ Record sale" (or "Sell" on any medicine) when a customer or patient buys items.' : undefined}
          />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>Sale #</th><th>Time</th><th>Customer / Type</th><th>Items sold</th><th className="num">Units</th><th className="num">Total</th><th>Sold by</th><th /></tr></thead>
              <tbody>
                {rows.map(sale => {
                  const summaryItems = (sale.items || []).map(entry => `${entry.medicine?.name || 'Medicine'} × ${entry.quantity}`);
                  return (
                    <tr key={sale.id}>
                      <td><button type="button" className="hms-link" onClick={() => setDetail(sale)}>{sale.saleNumber}</button></td>
                      <td>{formatDateTime(sale.createdAt)}</td>
                      <td>
                        {sale.patient ? (
                          <>
                            <strong>{fullName(sale.patient)}</strong>
                            <br />
                            <small className="hms-muted">{sale.patient.uhid}</small>{' '}
                          </>
                        ) : (
                          <span>Walk-in customer </span>
                        )}
                        {sale.prescription
                          ? <Badge value="INFO" label={`Rx ${sale.prescription.prescriptionNumber}`} />
                          : <Badge value="OK" label="Counter" />}
                      </td>
                      <td>{summaryItems.length ? summaryItems.join(', ') : '—'}</td>
                      <td className="num">{sale.totalUnits}</td>
                      <td className="num">{formatMoney(sale.total)}</td>
                      <td>{sale.soldBy?.displayName || '—'}</td>
                      <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => setDetail(sale)}>View</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {detail && <SaleDetailModal sale={detail} onClose={() => setDetail(null)} />}
      {selling && <SaleModal onClose={() => setSelling(false)} onSaved={refresh} />}
    </>
  );
}

export default function Pharmacy() {
  const { can } = useAuth();
  const [tab, setTab] = useState('medicines');
  const summary = useAsync(() => api('/pharmacy/summary').then(res => res.data), []);

  return (
    <>
      <PageHeader title="Pharmacy" subtitle="Medicine inventory, stock, and prescription dispensing" />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'medicines', label: 'Medicines & stock' },
          { value: 'sales', label: 'Sales' },
          ...(can('prescriptions:read') ? [{ value: 'prescriptions', label: 'Prescriptions' }] : [])
        ]}
      />
      {tab === 'medicines' && <MedicinesTab summary={summary} onSummaryChanged={summary.reload} />}
      {tab === 'sales' && <SalesTab summary={summary} onSummaryChanged={summary.reload} />}
      {tab === 'prescriptions' && <PrescriptionsTab summary={summary} onSummaryChanged={summary.reload} />}
    </>
  );
}
