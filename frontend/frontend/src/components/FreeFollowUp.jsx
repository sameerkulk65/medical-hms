import { useState } from 'react';
import { api } from '../api/client';
import { useAsync, formatDate } from '../hooks';
import { Badge, useFeedback } from './ui';

// Free follow-up period. After a paid consultation the patient may return to the same doctor free of charge for
// a number of days (30 by default). When the days run out, the next consultation is charged again.

export function FreePeriod({ window }) {
  if (!window) return <span className="hms-muted">—</span>;

  if (window.status === 'NONE') {
    return <><Badge value="NEUTRAL" label="Fee applies" /><br /><small className="hms-muted">No earlier paid visit</small></>;
  }

  if (window.status === 'EXPIRED') {
    return <><Badge value="CRITICAL" label="Free period over" /><br /><small className="hms-muted">Ended {formatDate(window.endsOn)} · fee applies</small></>;
  }

  const days = `${window.daysLeft} day${window.daysLeft === 1 ? '' : 's'} left`;

  return (
    <>
      <Badge value={window.daysLeft <= 5 ? 'WARNING' : 'ACTIVE'} label={`Free · ${days}`} />
      <br />
      <small className="hms-muted">
        {window.freeOnDueDate ? `Till ${formatDate(window.endsOn)}` : `Ends ${formatDate(window.endsOn)} · fee applies on the due date`}
      </small>
    </>
  );
}

// The head can change the number of free days. Everyone else just sees it.
export function FreePeriodSetting({ onSaved }) {
  const { toast } = useFeedback();
  const policy = useAsync(() => api('/appointments/followup-policy').then(res => res.data), []);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const data = policy.data;

  if (!data) return null;

  const value = draft ?? String(data.freeDays);

  async function save() {
    setSaving(true);

    try {
      const res = await api('/appointments/followup-policy', { method: 'PATCH', body: { freeDays: Number(value) } });

      toast.success(res.message || 'Saved.');
      setDraft(null);
      policy.reload();
      if (onSaved) onSaved();
    } catch (error) {
      toast.error(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="hms-toolbar" style={{ alignItems: 'center', gap: 10 }}>
      <strong>Free follow-up period</strong>
      {data.canChange ? (
        <>
          <input
            type="number"
            className="hms-input"
            style={{ width: 90 }}
            min={data.min}
            max={data.max}
            value={value}
            onChange={event => setDraft(event.target.value)}
            aria-label="Free follow-up days"
          />
          <span>days</span>
          <button type="button" className="hms-btn small primary" disabled={saving || draft === null || draft === String(data.freeDays)} onClick={save}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      ) : (
        <span>{data.freeDays} days</span>
      )}
      <small className="hms-muted">
        A patient who returns to the same doctor within this many days of a paid consultation is not charged. After that the consultation fee applies again.
      </small>
    </div>
  );
}
